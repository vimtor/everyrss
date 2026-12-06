import { Effect } from "effect"
import { UpstreamError } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import type { Http, HttpReply } from "./http.ts"
import type { Feed, Item, Source, StoredSource } from "./schema.ts"

export interface PluginContext {
  /** The engine's HTTP client, as Effects. Tests inject their own. */
  readonly http: Http
  /** The same client for Promise code: GET a URL and read the reply. */
  readonly get: (url: string, headers?: Readonly<Record<string, string>>) => Promise<HttpReply>
  readonly now: Effect.Effect<number>
}

/** What a provider or step returns: an Effect, or a Promise for plain async code. */
export type Result<A> = Effect.Effect<A, EveryRssError> | Promise<A>

export interface Resolved {
  readonly key: string
  readonly url: string
  readonly name: string
  readonly image: string | null
  readonly links?: readonly string[]
}

export interface Fetched {
  /** New and updated items. Items not listed are kept, up to the provider's `retain`. */
  readonly items: readonly Item[]
  /** Upstream confirmed nothing changed, through a conditional request. */
  readonly notModified?: boolean
  /** Keys of retained items upstream confirmed are gone, such as deleted videos. */
  readonly removed?: readonly string[]
  /** Cache validators for the next refresh, replacing the previous ones. */
  readonly validators?: Readonly<Record<string, string>>
  /** Updated source details, when upstream reports them. */
  readonly name?: string
  readonly image?: string | null
}

/** Where content comes from. Its `id` is also the first path segment of its feeds. */
export interface Provider {
  readonly id: string
  /** Human name for feed descriptions, such as `YouTube`. */
  readonly name?: string
  /** Items kept per source, newest first, so feeds outlive short upstream windows. */
  readonly retain?: number
  matches(url: URL): boolean
  /** The path reference for a URL when it's known without network access. */
  ref(url: URL): string | undefined
  /** The URL a path reference stands for. */
  url(ref: string): URL | undefined
  /** Finds the source a URL points to. Async functions work too; throw an everyrss error to choose the status. */
  resolve(url: URL, context: PluginContext): Result<Resolved>
  /** Gets the latest items. `source.items` and `source.validators` are what the last refresh kept. */
  fetch(source: StoredSource, context: PluginContext): Result<Fetched>
}

/** Runs on every item after a refresh. Return null to drop the item. */
export interface Step {
  readonly id: string
  /** Set it to save each item's result, for expensive steps. Change it to recompute. */
  readonly version?: string
  /** Milliseconds a saved result stays fresh. Without it, saved results last until the version changes. */
  readonly freshFor?: number
  appliesTo?(source: Source): boolean
  apply(
    item: Item,
    source: Source,
    context: PluginContext,
  ): Effect.Effect<Item | null, EveryRssError>
}

/** Runs on a whole feed's items at once, after the item steps, such as to dedupe or cap them. */
export interface FeedStep {
  readonly id: string
  apply(
    items: readonly Item[],
    sources: readonly Source[],
    context: PluginContext,
  ): Effect.Effect<readonly Item[], EveryRssError>
}

export interface Format {
  /** The file name feeds are served under, such as `rss.xml`. */
  readonly file: string
  readonly contentType: string
  /** Renders differently on every request, so it must not be cached. */
  readonly live?: boolean
  render(feed: Feed): string
}

/** A feed made of several sources, with its own steps. */
export interface FeedDefinition {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly link?: string
  readonly image?: string | null
  /** Feed paths such as `youtube/@3blue1brown`, or any link a provider supports. */
  readonly sources: readonly string[]
  /** Steps for this feed only, run after each source's own. */
  readonly steps?: readonly Plugin[]
  /** Items in the feed, newest first. Defaults to the engine's limit. */
  readonly limit?: number
}

export interface Plugin {
  readonly id: string
  readonly providers?: readonly Provider[]
  readonly steps?: readonly Step[]
  readonly feedSteps?: readonly FeedStep[]
  readonly formats?: readonly Format[]
  readonly feeds?: readonly FeedDefinition[]
}

export const definePlugin = <const P extends Plugin>(plugin: P): P => plugin

/** A custom feed of several sources, served by `engine.feed(id)`. */
export const defineFeed = (feed: FeedDefinition): Plugin => ({
  id: `feed:${feed.id}`,
  feeds: [feed],
})

export interface StepOptions {
  readonly id?: string
  /** Save each item's result under this version, for expensive callbacks such as AI calls. */
  readonly version?: string
  /** Milliseconds a saved result stays fresh before the callback runs again. Needs `version`. */
  readonly freshFor?: number
  /** Only run for some sources. */
  readonly appliesTo?: (source: Source) => boolean
}

type Callback<A> = (item: Item, source: Source) => A | Promise<A>

function step(
  name: string,
  options: StepOptions,
  apply: (item: Item, source: Source) => Effect.Effect<Item | null, UpstreamError>,
): Plugin {
  let definition: Step = { id: name, apply }
  if (options.version !== undefined) definition = { ...definition, version: options.version }
  if (options.freshFor !== undefined) definition = { ...definition, freshFor: options.freshFor }
  if (options.appliesTo !== undefined) definition = { ...definition, appliesTo: options.appliesTo }
  return { id: options.id ?? name, steps: [definition] }
}

const attempt = <A>(id: string, run: () => A | Promise<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve(run()),
    catch: () => new UpstreamError({ message: `Step ${id} failed` }),
  })

/** Keep the items a callback returns true for. */
export const filter = (predicate: Callback<boolean>, options: StepOptions = {}) =>
  step("filter", options, (item, source) =>
    attempt(options.id ?? "filter", () => predicate(item, source)).pipe(
      Effect.map((keep) => (keep ? item : null)),
    ),
  )

/** Replace each item with what a callback returns, or drop it by returning null. */
export const transform = (callback: Callback<Item | null>, options: StepOptions = {}) =>
  step("transform", options, (item, source) =>
    attempt(options.id ?? "transform", () => callback(item, source)),
  )

/** Replace a whole feed's items at once, such as to dedupe, reorder or cap them. */
export const transformFeed = (
  callback: (
    items: readonly Item[],
    sources: readonly Source[],
  ) => readonly Item[] | Promise<readonly Item[]>,
  options: { readonly id?: string } = {},
): Plugin => ({
  id: options.id ?? "transform-feed",
  feedSteps: [
    {
      id: "transform-feed",
      apply: (items, sources) =>
        attempt(options.id ?? "transform-feed", () => callback(items, sources)),
    },
  ],
})

export {
  InvalidInput,
  NotFound,
  RateLimited,
  Unavailable,
  UpstreamError,
  retryAfter,
} from "./errors.ts"
export type { EveryRssError } from "./errors.ts"
export type { Http, HttpReply } from "./http.ts"
export { Item, Source } from "./schema.ts"
export type { Feed, StoredSource } from "./schema.ts"
