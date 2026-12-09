import { Effect } from "effect"
import { InvalidInput } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import type { Http } from "./http.ts"
import type { Feed, Item, Source, StoredSource } from "./schema.ts"

export interface PluginContext {
  /** The engine's HTTP client. Tests inject their own. */
  readonly http: Http
  readonly now: Effect.Effect<number>
}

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
  /** Finds the source a URL points to. Fail with an everyrss error to choose the status. */
  resolve(url: URL, context: PluginContext): Effect.Effect<Resolved, EveryRssError>
  /** Gets the latest items. `source.items` and `source.validators` are what the last refresh kept. */
  fetch(source: StoredSource, context: PluginContext): Effect.Effect<Fetched, EveryRssError>
}

/** Runs on every item after a refresh. Return null to drop the item. */
export interface Step {
  readonly id: string
  /** Set it to save each item's result, for expensive steps. Change it to recompute. */
  readonly version?: string
  /** Milliseconds a saved result stays fresh. Without it, saved results last until the version changes. */
  readonly freshFor?: number
  /**
   * Whether to save a versioned step's result. One it doesn't save still applies, and runs again on
   * the next refresh, such as a video's while it hasn't premiered. `item` is the item the step
   * got. Default: save them all.
   */
  save?(result: Item | null, item: Item): boolean
  appliesTo?(source: Source): boolean
  apply(
    item: Item,
    source: Source,
    context: PluginContext,
  ): Effect.Effect<Item | null, EveryRssError>
  /**
   * Runs instead of `apply` on all the items a versioned step has no fresh result for, such as for
   * one API call per 50 items. Answers one result per item, in order; undefined leaves the item as
   * it is and saves nothing, so it runs again on the next refresh.
   */
  applyAll?(
    items: readonly Item[],
    source: Source,
    context: PluginContext,
  ): Effect.Effect<readonly (Item | null | undefined)[], EveryRssError>
  /**
   * Combines a saved result with the item's latest version, instead of using the saved result as
   * it was, so a step that saves one field doesn't freeze the rest.
   */
  merge?(item: Item, saved: Item): Item
  /**
   * Runs instead of `apply` on all of a source's items at once, for steps that remember something
   * about each source between refreshes, such as when they first saw each item. `state` is what
   * it answered last time for this source, in this feed, or undefined the first time, which a
   * source's first fetch always is; changing `version` starts over. Answers the items to keep, in
   * order, and the state to keep.
   */
  applyWithState?(
    items: readonly Item[],
    source: Source,
    context: PluginContext,
    state: string | undefined,
  ): Effect.Effect<{ readonly items: readonly Item[]; readonly state: string }, EveryRssError>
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
  /** Feed paths such as `youtube/3blue1brown`, or any link a provider supports. */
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

/** A plugin with one step, for `Filter.items()` and `Transform.items()` in both flavours. */
export function stepPlugin(name: string, options: StepOptions, apply: Step["apply"]): Plugin {
  let definition: Step = { id: name, apply }
  if (options.version !== undefined) definition = { ...definition, version: options.version }
  if (options.freshFor !== undefined) definition = { ...definition, freshFor: options.freshFor }
  if (options.appliesTo !== undefined) definition = { ...definition, appliesTo: options.appliesTo }
  return { id: options.id ?? name, steps: [definition] }
}

/** A plugin with one feed step, for `Transform.feed()` in both flavours. */
export const feedStepPlugin = (
  options: { readonly id?: string },
  apply: FeedStep["apply"],
): Plugin => ({
  id: options.id ?? "transform-feed",
  feedSteps: [{ id: "transform-feed", apply }],
})

/** A filter with a synchronous predicate, for built-in plugins such as `hideShorts()`. */
export const keepIf = (id: string, keep: (item: Item, source: Source) => boolean): Plugin =>
  stepPlugin("filter", { id }, (item, source) => Effect.succeed(keep(item, source) ? item : null))

/** Seconds, or a string such as `"90"`, `"90s"`, `"10m"`, `"1h30m"` or `"7d"`. */
export type DurationSpan = number | string

export interface DurationOptions {
  /** Shortest duration to keep, inclusive. */
  readonly min?: DurationSpan
  /** Longest duration to keep, inclusive. */
  readonly max?: DurationSpan
  /** Defaults to `duration`. */
  readonly id?: string
  /** Only run for some sources. */
  readonly appliesTo?: (source: Source) => boolean
}

const seconds = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800 } as const

/** The seconds in a string such as `"90"`, `"90s"`, `"10m"`, `"1h30m"`, `"7d"` or `"2w"`, or
 * undefined when it isn't one or is too long to count in milliseconds. */
export const parseSpan = (value: string): number | undefined => {
  const trimmed = value.trim().toLowerCase()
  const parts = /^\d+$/.test(trimmed)
    ? [[trimmed, trimmed, "s"]]
    : [...trimmed.matchAll(/(\d+)([wdhms])/g)]
  if (parts.length === 0 || parts.map((part) => part[0]).join("") !== trimmed) return undefined
  const total = parts.reduce(
    (sum, [, amount, unit]) => sum + Number(amount) * seconds[unit as keyof typeof seconds],
    0,
  )
  return Number.isSafeInteger(total * 1000) ? total : undefined
}

const spanSeconds = (value: DurationSpan, name: string) => {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0)
      throw new InvalidInput({ message: `Filter.duration() needs a ${name} of 0 or more` })
    return value
  }
  const parsed = parseSpan(value)
  if (parsed === undefined)
    throw new InvalidInput({
      message: `Filter.duration() doesn't understand ${value} as a ${name}`,
    })
  return parsed
}

/** Providers say "unknown" with null, but a plugin that leaves the field out must keep it too. */
const knownDuration = (duration: Item["duration"]): duration is number =>
  typeof duration === "number" && Number.isFinite(duration)

/** Whether an item lasts between `min` and `max` seconds, inclusive, or has no known duration. */
export const withinDuration = (item: Item, min: number | undefined, max: number | undefined) =>
  !knownDuration(item.duration) ||
  ((min === undefined || item.duration >= min * 1000) &&
    (max === undefined || item.duration <= max * 1000))

/**
 * Keeps items whose duration is between `min` and `max`, such as episodes of 10 to 60 minutes.
 * Items with no known duration are kept. Both bounds are in seconds or strings like `"10m"`.
 */
export function durationStep(options: DurationOptions = {}): Plugin {
  const min = options.min === undefined ? undefined : spanSeconds(options.min, "min")
  const max = options.max === undefined ? undefined : spanSeconds(options.max, "max")
  if (min === undefined && max === undefined)
    throw new InvalidInput({ message: "Filter.duration() needs a min or a max" })
  if (min !== undefined && max !== undefined && min > max)
    throw new InvalidInput({ message: "Filter.duration() needs a min no longer than its max" })
  const id = options.id ?? "duration"
  const settings: StepOptions =
    options.appliesTo === undefined ? { id } : { id, appliesTo: options.appliesTo }
  return stepPlugin("duration", settings, (item) =>
    Effect.succeed(withinDuration(item, min, max) ? item : null),
  )
}
