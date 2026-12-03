import { Effect, Schema } from "effect"
import { NotFound } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import { fetchHttp } from "./http.ts"
import type { Http } from "./http.ts"
import { registry } from "./plugin.ts"
import type { Plugin, PluginContext, Provider, Step } from "./plugin.ts"
import { Item } from "./schema.ts"
import type { Source, StoredSource } from "./schema.ts"
import type { Store } from "./store.ts"

export interface EngineOptions {
  readonly plugins: readonly Plugin[]
  readonly store: Store
  readonly http?: Http
  readonly now?: () => number
  /** Items per feed, newest first. */
  readonly limit?: number
}

export interface OpenOptions {
  /** Runs before a source is added, for limits. Fail to refuse it. */
  readonly beforeCreate?: Effect.Effect<void, EveryRssError>
}

const SavedResult = Schema.fromJsonString(Schema.NullOr(Item))
const decodeResult = Schema.decodeSync(SavedResult)
const encodeResult = Schema.encodeSync(SavedResult)

const newestFirst = (a: Item, b: Item) =>
  b.publishedAt - a.publishedAt || a.key.localeCompare(b.key)

export function createEngine(options: EngineOptions) {
  const plugins = registry(options.plugins)
  const { store, limit = 50 } = options
  const clock = options.now ?? Date.now
  const context: PluginContext = { http: options.http ?? fetchHttp(), now: Effect.sync(clock) }

  const provider = (id: string) => {
    const found = plugins.providers.get(id)
    return found
      ? Effect.succeed(found)
      : Effect.fail(new NotFound({ message: `Unknown provider ${id}` }))
  }

  const providerFor = (url: URL) => {
    for (const candidate of plugins.providers.values())
      if (candidate.matches(url)) return Effect.succeed(candidate)
    return Effect.fail(new NotFound({ message: "No provider supports this URL" }))
  }

  const parse = (input: string) =>
    URL.canParse(input)
      ? Effect.succeed(new URL(input))
      : Effect.fail(new NotFound({ message: "Not a URL" }))

  const runStep = Effect.fn("engine.runStep")(function* (
    step: Step,
    items: readonly Item[],
    source: Source,
  ) {
    if (step.appliesTo && !step.appliesTo(source)) return items
    if (step.version === undefined) {
      const results = yield* Effect.forEach(items, (item) => step.apply(item, source, context))
      return results.filter((item) => item !== null)
    }
    const key = (item: Item) => `${step.id}@${step.version}/${item.key}`
    const saved = yield* store.getResults(items.map(key))
    const computed = new Map<string, string>()
    const results = yield* Effect.forEach(
      items,
      Effect.fnUntraced(function* (item) {
        const value = saved.get(key(item))
        if (value !== undefined) return decodeResult(value)
        const result = yield* step.apply(item, source, context)
        computed.set(key(item), encodeResult(result))
        return result
      }),
      { concurrency: 4 },
    )
    if (computed.size > 0) yield* store.putResults(computed)
    return results.filter((item) => item !== null)
  })

  const refresh = Effect.fn("engine.refresh")(function* (source: StoredSource) {
    const upstream = yield* provider(source.provider)
    const fetched = yield* upstream.fetch(source, context)
    const byKey = new Map(source.items.map((item) => [item.key, item]))
    for (const item of fetched.items) byKey.set(item.key, item)
    const items = [...byKey.values()].sort(newestFirst).slice(0, upstream.retain ?? 100)
    let feed: readonly Item[] = items
    for (const step of plugins.steps) feed = yield* runStep(step, feed, source)
    const next: StoredSource = {
      ...source,
      name: fetched.name ?? source.name,
      image: fetched.image === undefined ? source.image : fetched.image,
      items,
      feed: feed.slice(0, limit),
      refreshedAt: clock(),
    }
    yield* store.putSource(next)
    return next
  })

  const create = Effect.fn("engine.create")(function* (
    upstream: Provider,
    url: URL,
    alias: string,
  ) {
    const resolved = yield* upstream.resolve(url, context)
    const id = `${upstream.id}:${resolved.key}`
    const existing = yield* store.getSource(id)
    const source: StoredSource = existing ?? {
      id,
      provider: upstream.id,
      key: resolved.key,
      url: resolved.url,
      name: resolved.name,
      image: resolved.image,
      links: resolved.links ?? [],
      items: [],
      feed: null,
      refreshedAt: null,
      createdAt: clock(),
    }
    if (!existing) yield* store.putSource(source)
    yield* store.putAlias(alias, id)
    return source
  })

  /** The source behind a feed path such as `youtube` + `@3blue1brown`, added and fetched on first use. */
  const open = Effect.fn("engine.open")(function* (
    providerId: string,
    ref: string,
    openOptions: OpenOptions = {},
  ) {
    const upstream = yield* provider(providerId)
    const url = upstream.url(ref)
    if (!url) return yield* new NotFound({ message: `Not a ${upstream.id} reference: ${ref}` })
    const alias = `${upstream.id}:${upstream.ref(url) ?? ref}`
    const id = yield* store.getAlias(alias)
    let source = id === undefined ? undefined : yield* store.getSource(id)
    if (!source) {
      if (openOptions.beforeCreate) yield* openOptions.beforeCreate
      source = yield* create(upstream, url, alias)
    }
    return source.feed === null ? yield* refresh(source) : source
  })

  /** The feed path for any supported URL, such as `youtube/@3blue1brown`. */
  const locate = Effect.fn("engine.locate")(function* (
    input: string,
    openOptions: OpenOptions = {},
  ) {
    const url = yield* parse(input)
    const upstream = yield* providerFor(url)
    const ref = upstream.ref(url)
    if (ref !== undefined) return `${upstream.id}/${ref}`
    if (openOptions.beforeCreate) yield* openOptions.beforeCreate
    const resolved = yield* upstream.resolve(url, context)
    return `${upstream.id}/${resolved.key}`
  })

  const format = (file: string | undefined) =>
    file === undefined ? plugins.defaultFormat : plugins.formats.get(file)

  /** Feed paths for a source's links that a provider recognises without network access. */
  const related = (source: Source) => {
    const paths = new Set<string>()
    for (const link of source.links) {
      if (!URL.canParse(link)) continue
      const url = new URL(link)
      for (const candidate of plugins.providers.values()) {
        const ref = candidate.matches(url) ? candidate.ref(url) : undefined
        if (ref !== undefined && `${candidate.id}:${ref}` !== source.id)
          paths.add(`${candidate.id}/${ref}`)
      }
    }
    return [...paths]
  }

  const render = (source: StoredSource, file: string | undefined, selfUrl: string) => {
    const found = format(file)
    if (!found) return Effect.fail(new NotFound({ message: `Unknown format ${file}` }))
    return Effect.sync(() => ({
      contentType: found.contentType,
      live: found.live === true,
      body: found.render({
        source,
        items: source.feed ?? [],
        related: related(source),
        selfUrl,
        now: clock(),
      }),
    }))
  }

  return {
    providers: [...plugins.providers.keys()],
    formats: [...plugins.formats.keys()],
    /** Whether a format renders differently on every request, so responses mustn't be cached. */
    live: (file: string | undefined) => format(file)?.live === true,
    open,
    locate,
    refresh,
    render,
  }
}

export type Engine = ReturnType<typeof createEngine>
