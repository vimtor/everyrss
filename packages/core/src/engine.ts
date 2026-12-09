import { Effect, Schema } from "effect"
import { InvalidInput, NotFound } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import { read as readQuery } from "./filters.ts"
import { fetchHttp } from "./http.ts"
import type { Http } from "./http.ts"
import type {
  FeedDefinition,
  FeedStep,
  Format,
  Plugin,
  PluginContext,
  Provider,
  Step,
} from "./plugin-core.ts"
import { Item } from "./schema.ts"
import type { Feed, Source, StoredSource } from "./schema.ts"
import type { Store } from "./store-core.ts"

export interface EngineOptions {
  readonly plugins: readonly Plugin[]
  readonly store: Store
  readonly http?: Http
  readonly now?: () => number
  /** Items per feed, newest first. */
  readonly limit?: number
}

export interface OpenOptions {
  /**
   * Runs right before a new source is saved, for limits: after its link resolved, and only when no
   * source by that identity exists yet. Fail to refuse it.
   */
  readonly beforeCreate?: Effect.Effect<void, EveryRssError>
  /**
   * Refresh a source on read once its feed is older than this many milliseconds. If the refresh
   * fails, the feed as it was is returned. Without it, reads only fetch sources never fetched.
   */
  readonly maxAge?: number
}

export interface RenderOptions {
  /**
   * Query parameters from the feed's address, such as `?include=`, `?exclude=` and `?limit=`.
   * The self link carries the ones it understands; the rest are ignored.
   */
  readonly query?: URLSearchParams
}

/** A custom feed with its sources opened and its items merged, ready to render. */
export interface CustomFeed {
  readonly definition: FeedDefinition
  readonly sources: readonly StoredSource[]
  readonly items: readonly Item[]
}

const SavedResult = Schema.fromJsonString(
  Schema.Struct({ item: Schema.NullOr(Item), at: Schema.Finite }),
)
const decodeResult = Schema.decodeUnknownOption(SavedResult)
const encodeResult = Schema.encodeSync(SavedResult)

const newestFirst = (a: Item, b: Item) =>
  b.publishedAt - a.publishedAt || a.key.localeCompare(b.key)

function registry(plugins: readonly Plugin[]) {
  const unique = <A>(entries: readonly A[], name: (entry: A) => string, kind: string) => {
    const map = new Map<string, A>()
    for (const entry of entries) {
      if (map.has(name(entry)))
        throw new InvalidInput({ message: `Duplicate ${kind}: ${name(entry)}` })
      map.set(name(entry), entry)
    }
    return map
  }
  unique(plugins, (plugin) => plugin.id, "plugin")
  const providers = unique(
    plugins.flatMap((plugin) => plugin.providers ?? []),
    (provider) => provider.id,
    "provider",
  )
  const scoped =
    <A extends { readonly id: string }>(
      pick: (plugin: Plugin) => readonly A[] | undefined,
      kind: string,
    ) =>
    (list: readonly Plugin[]) => [
      ...unique(
        list.flatMap((plugin) =>
          (pick(plugin) ?? []).map((entry) => ({ ...entry, id: `${plugin.id}/${entry.id}` })),
        ),
        (entry) => entry.id,
        kind,
      ).values(),
    ]
  const steps = scoped<Step>((plugin) => plugin.steps, "step")
  const feedSteps = scoped<FeedStep>((plugin) => plugin.feedSteps, "feed step")
  const formats = unique(
    plugins.flatMap((plugin) => plugin.formats ?? []),
    (format) => format.file,
    "format",
  )
  const feeds = unique(
    plugins.flatMap((plugin) => plugin.feeds ?? []),
    (feed) => feed.id,
    "feed",
  )
  const first = formats.values().next()
  if (first.done) throw new InvalidInput({ message: "Install a format plugin, for example rss()" })
  return {
    providers,
    steps: steps(plugins),
    feedSteps: feedSteps(plugins),
    formats,
    feeds,
    defaultFormat: first.value,
    scopedSteps: steps,
    scopedFeedSteps: feedSteps,
  }
}

export function createEngine(options: EngineOptions) {
  const plugins = registry(options.plugins)
  const { store, limit = 50 } = options
  const clock = options.now ?? Date.now
  const http = options.http ?? fetchHttp()
  const context: PluginContext = { http, now: Effect.sync(clock) }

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
    scope: string,
    fresh: boolean,
  ) {
    if (step.appliesTo && !step.appliesTo(source)) return items
    if (step.applyWithState !== undefined) {
      const key = `${step.id}@${step.version ?? ""}#${scope}`
      // A source's first fetch starts over, whatever an earlier source by its id left behind.
      const saved = fresh ? undefined : (yield* store.getResults([key])).get(key)
      const next = yield* step.applyWithState(items, source, context, saved)
      if (next.state !== saved) yield* store.putResults(new Map([[key, next.state]]))
      return next.items
    }
    if (step.version === undefined) {
      const results = yield* Effect.forEach(items, (item) => step.apply(item, source, context))
      return results.filter((item) => item !== null)
    }
    // A custom feed's steps save under the feed, so two feeds' steps with one id don't share
    // results. A source's own keep the keys they always had.
    const prefix = scope === source.id ? "" : `${scope}/`
    const key = (item: Item) => `${step.id}@${step.version}/${prefix}${item.key}`
    const saved = yield* store.getResults(items.map(key))
    const now = clock()
    const results: (Item | null)[] = []
    const pending: { readonly index: number; readonly item: Item }[] = []
    for (const [index, item] of items.entries()) {
      const value = saved.get(key(item))
      const result = value === undefined ? undefined : decodeResult(value)
      if (
        result?._tag === "Some" &&
        (step.freshFor === undefined || now - result.value.at < step.freshFor)
      ) {
        const kept = result.value.item
        results[index] = kept === null || step.merge === undefined ? kept : step.merge(item, kept)
      } else pending.push({ index, item })
    }
    const inputs = pending.map((entry) => entry.item)
    const next: readonly (Item | null | undefined)[] =
      inputs.length === 0
        ? []
        : step.applyAll === undefined
          ? yield* Effect.forEach(inputs, (item) => step.apply(item, source, context), {
              concurrency: 4,
            })
          : yield* step.applyAll(inputs, source, context)
    const computed = new Map<string, string>()
    for (const [position, { index, item }] of pending.entries()) {
      const result = next[position]
      results[index] = result === undefined ? item : result
      if (result !== undefined && (step.save === undefined || step.save(result, item)))
        computed.set(key(item), encodeResult({ item: result, at: now }))
    }
    if (computed.size > 0) yield* store.putResults(computed)
    return results.filter((item) => item !== null)
  })

  const runSteps = Effect.fn("engine.runSteps")(function* (
    steps: readonly Step[],
    feedSteps: readonly FeedStep[],
    items: readonly Item[],
    source: Source,
    scope = source.id,
    fresh = false,
  ) {
    let feed = items
    for (const step of steps) feed = yield* runStep(step, feed, source, scope, fresh)
    for (const step of feedSteps) feed = yield* step.apply(feed, [source], context)
    return feed
  })

  const refresh = Effect.fn("engine.refresh")(function* (source: StoredSource) {
    const upstream = yield* provider(source.provider)
    const fetched = yield* upstream.fetch(source, context)
    const byKey = new Map(source.items.map((item) => [item.key, item]))
    if (!fetched.notModified) for (const item of fetched.items) byKey.set(item.key, item)
    for (const key of fetched.removed ?? []) byKey.delete(key)
    const items = [...byKey.values()].sort(newestFirst).slice(0, upstream.retain ?? 100)
    const feed = yield* runSteps(
      plugins.steps,
      plugins.feedSteps,
      items,
      source,
      source.id,
      source.feed === null,
    )
    const next: StoredSource = {
      ...source,
      name: fetched.name ?? source.name,
      image: fetched.image === undefined ? source.image : fetched.image,
      items,
      feed: feed.slice(0, limit),
      validators: fetched.validators ?? source.validators,
      refreshedAt: clock(),
    }
    yield* store.putSource(next)
    return next
  })

  const create = Effect.fn("engine.create")(function* (
    upstream: Provider,
    url: URL,
    alias: string,
    beforeCreate: Effect.Effect<void, EveryRssError> | undefined,
  ) {
    const resolved = yield* upstream.resolve(url, context)
    const id = `${upstream.id}:${resolved.key}`
    const existing = yield* store.getSource(id)
    // Links that don't resolve, and new aliases of known sources, don't count as new sources.
    if (!existing && beforeCreate) yield* beforeCreate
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
      validators: {},
      refreshedAt: null,
      createdAt: clock(),
    }
    if (!existing) yield* store.putSource(source)
    yield* store.putAlias(alias, id)
    return source
  })

  const canonicalRef = (upstream: Provider, url: URL, ref: string) => upstream.ref(url) ?? ref

  /** The source behind a feed path such as `youtube` + `@3blue1brown`, added and fetched on first use. */
  const open = Effect.fn("engine.open")(function* (
    providerId: string,
    ref: string,
    openOptions: OpenOptions = {},
  ) {
    const upstream = yield* provider(providerId)
    const url = upstream.url(ref)
    if (!url) return yield* new NotFound({ message: `Not a ${upstream.id} reference: ${ref}` })
    const alias = `${upstream.id}:${canonicalRef(upstream, url, ref)}`
    const id = yield* store.getAlias(alias)
    let source = id === undefined ? undefined : yield* store.getSource(id)
    if (!source) source = yield* create(upstream, url, alias, openOptions.beforeCreate)
    if (source.feed === null) return yield* refresh(source)
    const stale =
      openOptions.maxAge !== undefined &&
      source.refreshedAt !== null &&
      clock() - source.refreshedAt > openOptions.maxAge
    const current = source
    return stale ? yield* refresh(current).pipe(Effect.orElseSucceed(() => current)) : current
  })

  /** The feed path for any supported URL, such as `youtube/3blue1brown`. */
  const locate = Effect.fn("engine.locate")(function* (input: string) {
    const url = yield* parse(input)
    const upstream = yield* providerFor(url)
    const ref = upstream.ref(url)
    if (ref !== undefined) return `${upstream.id}/${ref}`
    const resolved = yield* upstream.resolve(url, context)
    return `${upstream.id}/${resolved.key}`
  })

  /**
   * A feed path in the form its source is saved under, such as `youtube/3blue1brown` for
   * `youtube/@3blue1brown`. Paths no provider recognises come back as they were.
   */
  const canonical = (path: string) => {
    const slash = path.indexOf("/")
    const upstream = slash < 0 ? undefined : plugins.providers.get(path.slice(0, slash))
    if (upstream === undefined) return path
    const ref = path.slice(slash + 1)
    const url = upstream.url(ref)
    return url === undefined ? path : `${upstream.id}/${canonicalRef(upstream, url, ref)}`
  }

  /** Opens a feed path like `youtube/3blue1brown`, or any supported link. */
  const openPath = Effect.fn("engine.openPath")(function* (
    input: string,
    openOptions: OpenOptions = {},
  ) {
    const path = URL.canParse(input) ? yield* locate(input) : input
    const slash = path.indexOf("/")
    if (slash < 0) return yield* new NotFound({ message: `Not a feed path: ${input}` })
    return yield* open(path.slice(0, slash), path.slice(slash + 1), openOptions)
  })

  /** A custom feed defined with `defineFeed()`, merging its sources' feeds. */
  const feed = Effect.fn("engine.feed")(function* (id: string, openOptions: OpenOptions = {}) {
    const definition = plugins.feeds.get(id)
    if (!definition) return yield* new NotFound({ message: `Unknown feed ${id}` })
    const sources = yield* Effect.forEach(
      definition.sources,
      (path) => openPath(path, openOptions),
      {
        concurrency: 4,
      },
    )
    const steps = plugins.scopedSteps(definition.steps ?? [])
    const feedSteps = plugins.scopedFeedSteps(definition.steps ?? [])
    const perSource = yield* Effect.forEach(sources, (source) =>
      runSteps(steps, [], source.feed ?? [], source, `feed:${definition.id}/${source.id}`),
    )
    let items: readonly Item[] = [
      ...new Map(perSource.flat().map((item) => [item.key, item])).values(),
    ].sort(newestFirst)
    for (const step of feedSteps) items = yield* step.apply(items, sources, context)
    const custom: CustomFeed = {
      definition,
      sources,
      items: items.slice(0, definition.limit ?? limit),
    }
    return custom
  })

  const format = (file: string | undefined): Format | undefined =>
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

  const document = (target: StoredSource | CustomFeed, selfUrl: string): Feed => {
    if ("definition" in target) {
      const { definition } = target
      return {
        title: definition.title,
        description: definition.description ?? `${definition.title}, via everyrss`,
        link: definition.link ?? selfUrl,
        image: definition.image ?? null,
        items: target.items,
        sources: target.sources,
        related: [],
        selfUrl,
        now: clock(),
      }
    }
    const name = plugins.providers.get(target.provider)?.name ?? target.provider
    return {
      title: target.name,
      description: `${target.name} on ${name}, via everyrss`,
      link: target.url,
      image: target.image,
      items: target.feed ?? [],
      sources: [target],
      related: related(target),
      selfUrl,
      now: clock(),
    }
  }

  /** Renders a source's feed, or a custom feed, in one of the installed formats. */
  const render = (
    target: StoredSource | CustomFeed,
    file: string | undefined,
    selfUrl: string,
    renderOptions: RenderOptions = {},
  ) =>
    Effect.gen(function* () {
      const found = format(file)
      if (!found) return yield* new NotFound({ message: `Unknown format ${file}` })
      const query =
        renderOptions.query === undefined ? undefined : yield* readQuery(renderOptions.query)
      const feed = document(target, query === undefined ? selfUrl : selfUrl + query.search)
      return {
        contentType: found.contentType,
        live: found.live === true,
        body: found.render(query === undefined ? feed : query.apply(feed)),
      }
    })

  return {
    providers: [...plugins.providers.keys()],
    formats: [...plugins.formats.keys()],
    feeds: [...plugins.feeds.keys()],
    /** Whether a format renders differently on every request, so responses mustn't be cached. */
    live: (file: string | undefined) => format(file)?.live === true,
    open,
    openPath,
    locate,
    canonical,
    refresh,
    feed,
    render,
  }
}

export type Engine = ReturnType<typeof createEngine>
