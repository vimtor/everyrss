import { Clock, Context, Effect, Layer, Schema } from "effect"
import { cacheLayer } from "./cache.ts"
import { defaultPolicy } from "./auth.ts"
import { InvalidInput, NotFound, Unauthorized, Unavailable, UpstreamError } from "./errors.ts"
import type { FeedBrewError } from "./errors.ts"
import type { FeedDefinition, PluginContext, Registry } from "./plugin.ts"
import { CreateUrl, FeedDocument, Identifier, Item, UrlReference } from "./schema.ts"
import type { FeedLink, Principal, Source, UrlInfo } from "./schema.ts"
import { retriever, SourceSnapshot } from "./retrieval.ts"
import { Crypto, Http, Storage } from "./services.ts"
import type { Policy } from "./services.ts"

export interface RenderInput {
  readonly id: string
  readonly format: string
  readonly limit: number
  readonly selfUrl: string
  /** Authorized catalog supplied by an embedding application; omitted means the whole catalog. */
  readonly sourceIds?: readonly string[]
}

export class Engine extends Context.Service<
  Engine,
  {
    createUrl(principal: Principal, input: CreateUrl): Effect.Effect<UrlInfo, FeedBrewError>
    listUrls(principal: Principal): Effect.Effect<readonly UrlInfo[], FeedBrewError>
    getUrl(principal: Principal, id: string): Effect.Effect<UrlInfo, FeedBrewError>
    deleteUrl(principal: Principal, id: string): Effect.Effect<void, FeedBrewError>
    listFeeds(
      principal: Principal,
      sourceIds?: readonly string[],
    ): Effect.Effect<readonly FeedLink[], FeedBrewError>
    getFeed(
      principal: Principal,
      id: string,
      sourceIds?: readonly string[],
    ): Effect.Effect<FeedDefinition, FeedBrewError>
    render(
      principal: Principal,
      input: RenderInput,
    ): Effect.Effect<
      { body: string; contentType: string; etag: string; visibility: "public" | "private" },
      FeedBrewError
    >
  }
>()("@feedbrew/core/Engine") {}

export function engineLayer(registry: Registry, policy: Policy = defaultPolicy) {
  return Layer.effect(
    Engine,
    Effect.gen(function* () {
      const storage = yield* Storage
      const http = yield* Http
      const crypto = yield* Crypto
      const cache = yield* cacheLayer
      const retrieval = yield* retriever
      const context: PluginContext = {
        http,
        now: Clock.currentTimeMillis,
      }

      const requireSource = Effect.fn("Engine.requireSource")(function* (id: string) {
        const source = yield* storage.getSource(id)
        if (!source) return yield* new NotFound({ message: "URL not found" })
        return source
      })

      const providerFor = (id: string) => {
        const provider = registry.sources.find((candidate) => candidate.id === id)
        return provider
          ? Effect.succeed(provider)
          : Effect.fail(new InvalidInput({ message: `Source provider is not installed: ${id}` }))
      }

      const describeFeed = (definition: FeedDefinition): FeedLink => ({
        id: definition.id,
        title: definition.title,
        formats: registry.renderers.map((renderer) => ({
          format: renderer.id,
          path: `/f/${encodeURIComponent(definition.id)}/${renderer.id}`,
        })),
      })

      const describeUrl = (source: Source, sources: readonly Source[]): UrlInfo => ({
        id: source.id,
        url: source.url,
        feeds: registry.feeds
          .flatMap((provider) => provider.list(sources))
          .filter((definition) => definition.sourceIds.includes(source.id))
          .map(describeFeed),
      })

      const selectSources = Effect.fn("Engine.selectSources")(function* (
        sourceIds?: readonly string[],
      ) {
        const catalog = yield* storage.listSources
        const allowed =
          sourceIds === undefined
            ? undefined
            : yield* Schema.decodeEffect(Schema.Array(Identifier))(sourceIds).pipe(
                Effect.mapError((error) => new InvalidInput({ message: error.message })),
              )
        const selection = allowed === undefined ? undefined : new Set(allowed)
        const sources =
          selection === undefined ? catalog : catalog.filter((source) => selection.has(source.id))
        if (selection !== undefined && sources.length !== selection.size)
          return yield* new NotFound({ message: "Selected URL not found" })
        return sources
      })

      const resolveFeed = Effect.fn("Engine.resolveFeed")(function* (
        id: string,
        sourceIds?: readonly string[],
      ) {
        const sources = yield* selectSources(sourceIds)
        const matches = registry.feeds.flatMap((provider) => {
          const definition = provider.resolve(id, sources)
          return definition ? [definition] : []
        })
        if (matches.length > 1)
          return yield* new InvalidInput({ message: `Multiple plugins define feed ${id}` })
        const definition = matches[0]
        if (!definition) return yield* new NotFound({ message: "Feed not found" })
        const selected = definition.sourceIds.map((sourceId) =>
          sources.find((source) => source.id === sourceId),
        )
        const available = selected.filter((source) => source !== undefined)
        if (selected.length !== available.length)
          return yield* new InvalidInput({ message: "Feed references an unavailable source" })
        return {
          definition: { ...definition, visibility: definition.visibility ?? "public" },
          sources: available,
        }
      })

      const accessFeed = Effect.fn("Engine.accessFeed")(function* (
        principal: Principal,
        id: string,
        sourceIds?: readonly string[],
      ) {
        yield* policy.authorize(principal, "feeds:read", id)
        const resolved = yield* resolveFeed(id, sourceIds)
        if (resolved.definition.visibility === "private" && principal.role === "anonymous") {
          return yield* new Unauthorized({
            message: "Authentication is required for this feed",
          })
        }
        return resolved
      })

      const loadSource = Effect.fn("Engine.loadSource")(function* (source: Source) {
        const provider = yield* providerFor(source.provider)
        const cacheKey = `retrieval:${source.id}:${yield* crypto.hash(provider.revision)}`
        const snapshot = yield* cache.memo(cacheKey, SourceSnapshot, (previous) =>
          Effect.gen(function* () {
            const response = yield* retrieval.fetch(provider, source, previous)
            if (response.items !== null) {
              const items = yield* Effect.forEach(response.items, (item) =>
                Effect.map(crypto.id, (id) => ({ ...item, id })),
              )
              yield* storage.writeItems(source.id, items, response.removed)
            }
            return {
              value: response.value,
              freshFor: response.freshFor,
            }
          }),
        )
        return { items: yield* storage.readItems(source.id), image: snapshot.image }
      })

      const materialize = Effect.fn("Engine.materialize")(function* (
        definition: FeedDefinition,
        sources: readonly Source[],
      ) {
        const stamp = yield* cache.fingerprint({
          definition: { ...definition },
          sources,
          plugins: registry.versions,
        })
        const compute = Effect.gen(function* () {
          const groups = yield* Effect.forEach(
            sources,
            (source) =>
              Effect.gen(function* () {
                const snapshot = yield* loadSource(source)
                const items = yield* Effect.forEach(
                  snapshot.items,
                  (original) =>
                    Effect.gen(function* () {
                      let item: Item | null = original
                      for (const step of registry.transforms) {
                        if (item === null) break
                        if (!step.matches(source)) continue
                        const input: Item = item
                        if (step.cache === false) {
                          item = yield* step.apply(input, source, context)
                          continue
                        }
                        const hash = yield* cache.fingerprint({
                          item: input,
                          source,
                          id: step.id,
                          revision: step.revision,
                        })
                        item = yield* cache.memo(`item:${hash}`, Schema.NullOr(Item), () =>
                          step.apply(input, source, context).pipe(
                            Effect.map((value) => ({
                              value,
                              freshFor: step.freshFor ?? 365 * 86_400_000,
                            })),
                          ),
                        )
                      }
                      return item
                    }),
                  { concurrency: 4 },
                )
                return { items, image: snapshot.image }
              }),
            { concurrency: 4 },
          )
          const unique = new Map<string, Item>()
          for (const item of groups.flatMap((group) => group.items)) {
            if (
              item !== null &&
              item.updatedAt > (unique.get(item.upstreamKey)?.updatedAt ?? -Infinity)
            )
              unique.set(item.upstreamKey, item)
          }
          const image = definition.image ?? (groups.length === 1 ? groups[0]?.image : undefined)
          let document: FeedDocument = {
            id: definition.id,
            title: definition.title,
            description: definition.description,
            link: definition.link,
            items: [...unique.values()],
          }
          if (image) document = { ...document, image }
          for (const step of registry.feedTransforms) {
            const input = document
            const hash = yield* cache.fingerprint({
              document: input,
              id: step.id,
              revision: step.revision,
            })
            document = yield* cache.memo(`document:${hash}`, FeedDocument, () =>
              step
                .apply(input, context)
                .pipe(
                  Effect.map((value) => ({ value, freshFor: step.freshFor ?? 365 * 86_400_000 })),
                ),
            )
          }
          document = {
            ...document,
            items: [...document.items]
              .sort(
                (a, b) =>
                  b.publishedAt - a.publishedAt || a.upstreamKey.localeCompare(b.upstreamKey),
              )
              .slice(0, 100),
          }
          yield* storage.pruneCache((yield* Clock.currentTimeMillis) - 30 * 86_400_000)
          return { value: document, freshFor: 1_000 }
        }).pipe(
          Effect.timeout("25 seconds"),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(
              new Unavailable({ message: "Content processing exceeded the request budget" }),
            ),
          ),
        )
        if (registry.transforms.some((step) => step.cache === false)) return (yield* compute).value
        return yield* cache.memo(`feed:${stamp}`, FeedDocument, () => compute)
      })

      const parseUrl = (value: string) =>
        Effect.try({
          try: () => new URL(value),
          catch: () => new InvalidInput({ message: "Invalid URL" }),
        })

      const resolveUrl = Effect.fn("Engine.resolveUrl")(function* (url: URL) {
        const matching = registry.sources.filter((provider) =>
          provider.backends.some((backend) => backend.matches(url)),
        )
        if (matching.length !== 1)
          return yield* new InvalidInput({
            message:
              matching.length === 0
                ? "URL is not supported"
                : "URL matches multiple providers; group compatible backends with fallback()",
          })
        const provider = matching[0]!
        return { provider, resolved: yield* retrieval.resolve(provider, url) }
      })

      return Engine.of({
        createUrl: Effect.fn("Engine.createUrl")(function* (principal, input) {
          yield* policy.authorize(principal, "urls:write", "*")
          const parsed = yield* Schema.decodeEffect(CreateUrl)(input).pipe(
            Effect.mapError((cause) => new InvalidInput({ message: cause.message })),
          )
          const url = yield* parseUrl(parsed.url)
          const current = yield* storage.listSources
          const existing = current.find((source) => source.url === url.toString())
          if (existing) return describeUrl(existing, current)
          const { provider, resolved } = yield* resolveUrl(url)
          const now = yield* Clock.currentTimeMillis
          const source = yield* storage.createSource({
            id: yield* crypto.id,
            provider: provider.id,
            upstreamKey: resolved.upstreamKey,
            url: resolved.url,
            name: resolved.name,
            createdAt: now,
            updatedAt: now,
          })
          return describeUrl(source, yield* storage.listSources)
        }),
        listUrls: Effect.fn("Engine.listUrls")(function* (principal) {
          yield* policy.authorize(principal, "urls:read", "*")
          const sources = yield* storage.listSources
          return sources.map((source) => describeUrl(source, sources))
        }),
        getUrl: Effect.fn("Engine.getUrl")(function* (principal, id) {
          yield* policy.authorize(principal, "urls:read", id)
          const source = yield* requireSource(id)
          return describeUrl(source, yield* storage.listSources)
        }),
        deleteUrl: Effect.fn("Engine.deleteUrl")(function* (principal, reference) {
          yield* policy.authorize(principal, "urls:write", reference)
          yield* Schema.decodeEffect(UrlReference)(reference).pipe(
            Effect.mapError((cause) => new InvalidInput({ message: cause.message })),
          )
          let id = reference
          if (!Schema.is(Identifier)(reference)) {
            const url = yield* parseUrl(reference)
            const catalog = yield* storage.listSources
            let source = catalog.find((entry) => entry.url === url.toString())
            if (!source) {
              const { provider, resolved } = yield* resolveUrl(url)
              source = catalog.find(
                (entry) =>
                  entry.provider === provider.id && entry.upstreamKey === resolved.upstreamKey,
              )
            }
            if (!source) return yield* new NotFound({ message: "URL not found" })
            id = source.id
            yield* policy.authorize(principal, "urls:write", id)
          }
          if (!(yield* storage.deleteSource(id)))
            return yield* new NotFound({ message: "URL not found" })
        }),
        listFeeds: Effect.fn("Engine.listFeeds")(function* (principal, sourceIds) {
          yield* policy.authorize(principal, "urls:read", "*")
          const catalog = yield* selectSources(sourceIds)
          const definitions = registry.feeds.flatMap((provider) => provider.list(catalog))
          const ids = new Set<string>()
          for (const definition of definitions) {
            if (ids.has(definition.id))
              return yield* new InvalidInput({
                message: `Multiple plugins define feed ${definition.id}`,
              })
            ids.add(definition.id)
            yield* policy.authorize(principal, "feeds:read", definition.id)
          }
          return definitions
            .map(describeFeed)
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        }),
        getFeed: Effect.fn("Engine.getFeed")(function* (principal, id, sourceIds) {
          return (yield* accessFeed(principal, id, sourceIds)).definition
        }),
        render: Effect.fn("Engine.render")(function* (principal, input) {
          const { definition, sources } = yield* accessFeed(principal, input.id, input.sourceIds)
          if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100)
            return yield* new InvalidInput({ message: "limit must be an integer from 1 to 100" })
          const renderer = registry.renderers.find((entry) => entry.id === input.format)
          if (!renderer) return yield* new NotFound({ message: "Format is not installed" })
          const document = yield* materialize(definition, sources)
          const rendered = yield* Effect.try({
            try: () =>
              renderer.render(
                { ...document, items: document.items.slice(0, input.limit) },
                input.selfUrl,
              ),
            catch: () => new UpstreamError({ message: `Renderer ${renderer.id} failed` }),
          })
          const body = Effect.isEffect(rendered) ? yield* rendered : rendered
          return {
            body,
            contentType: renderer.contentType,
            etag: `"${yield* crypto.hash(body)}"`,
            visibility: definition.visibility,
          }
        }),
      })
    }),
  )
}
