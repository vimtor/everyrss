import { Effect } from "effect"
import { createEngine as createEffectEngine } from "./engine.ts"
import type { CustomFeed, OpenOptions as EffectOpenOptions } from "./engine.ts"
import { fetchHttp } from "./http.ts"
import type { Plugin } from "./plugin-core.ts"
import type { Store } from "./store-core.ts"
import type { EveryRssError } from "./errors.ts"
import type { StoredSource } from "./schema.ts"

export interface EngineOptions {
  readonly plugins: readonly Plugin[]
  readonly store: Store
  /** The fetch to use for upstream requests, such as a mock in tests. Default: the platform's. */
  readonly fetch?: (input: string, init: RequestInit) => Promise<Response>
  readonly now?: () => number
  /** Items per feed, newest first. Default: 50. */
  readonly limit?: number
}

export interface OpenOptions {
  /** Runs before a source is added, for limits. Throw to refuse it. */
  readonly beforeCreate?: () => void | Promise<void>
  /** Refresh a source on read once its feed is older than this many milliseconds. */
  readonly maxAge?: number
}

const run = <A>(effect: Effect.Effect<A, EveryRssError>) => Effect.runPromise(effect)

const effectOptions = (options: OpenOptions = {}): EffectOpenOptions => {
  let next: EffectOpenOptions = {}
  const { beforeCreate, maxAge } = options
  if (beforeCreate)
    next = {
      ...next,
      beforeCreate: Effect.promise(() => Promise.resolve(beforeCreate())),
    }
  if (maxAge !== undefined) next = { ...next, maxAge }
  return next
}

/**
 * The everyrss engine: give it plugins and a store, then open feeds and render them. Methods return
 * Promises that reject with everyrss errors, such as `NotFound`. For Effect, use `everyrss/effect`.
 */
export function createEngine(options: EngineOptions) {
  const { fetch, ...rest } = options
  const engine = createEffectEngine(
    fetch === undefined ? rest : { ...rest, http: fetchHttp({ fetch }) },
  )
  return {
    providers: engine.providers,
    formats: engine.formats,
    feeds: engine.feeds,
    /** Whether a format renders differently on every request, so responses mustn't be cached. */
    live: engine.live,
    /** A source's feed by path, such as `("youtube", "@3blue1brown")`, added and fetched on first use. */
    open: (provider: string, ref: string, openOptions?: OpenOptions) =>
      run(engine.open(provider, ref, effectOptions(openOptions))),
    /** A source's feed by path like `youtube/@3blue1brown`, or by any supported link. */
    openPath: (input: string, openOptions?: OpenOptions) =>
      run(engine.openPath(input, effectOptions(openOptions))),
    /** The feed path for any supported link, such as `youtube/@3blue1brown`. */
    locate: (link: string, openOptions?: OpenOptions) =>
      run(engine.locate(link, effectOptions(openOptions))),
    /** Fetches a source again and runs its steps. Call it on your own schedule. */
    refresh: (source: StoredSource) => run(engine.refresh(source)),
    /** A custom feed defined with `defineFeed()`. */
    feed: (id: string, openOptions?: OpenOptions) =>
      run(engine.feed(id, effectOptions(openOptions))),
    /** Renders a source's feed or a custom feed in an installed format, such as `rss.xml`. */
    render: (target: StoredSource | CustomFeed, file: string | undefined, selfUrl: string) =>
      run(engine.render(target, file, selfUrl)),
    /** The same engine with Effect values. */
    effect: engine,
  }
}

export type Engine = ReturnType<typeof createEngine>
export type { CustomFeed } from "./engine.ts"
export {
  InvalidInput,
  NotFound,
  RateLimited,
  StorageError,
  Unavailable,
  UpstreamError,
  type EveryRssError,
} from "./errors.ts"
export { Item, Source, type Feed, type StoredSource } from "./schema.ts"
export { fetchHttp, type FetchHttpOptions, type Http, type HttpReply } from "./http.ts"
export { defineFeed, type FeedDefinition, type Plugin } from "./plugin-core.ts"
export type { Store } from "./store-core.ts"
