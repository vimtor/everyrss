import { Effect, Schema } from "effect"
import { InvalidInput } from "./errors.ts"
import { parseSpan, withinDuration } from "./plugin-core.ts"
import type { Feed, Item } from "./schema.ts"

/** How a query parameter changes a feed before it renders. */
export type Apply = (feed: Feed) => Feed

/** One query parameter readers can add to a feed's address. */
export interface Filter {
  /** The parameter's name in the query string, such as `include`. */
  readonly name: string
  /** What it does, for MCP clients that read feeds with the same filters. */
  readonly description: string
  /** The JSON type tools take its value as. Default: string. */
  readonly type?: "string" | "integer"
  /** The only values it takes, when it takes a few words. */
  readonly values?: readonly string[]
  /** Reads its value. Fail with `InvalidInput` to refuse the request. */
  parse(value: string): Effect.Effect<Apply, InvalidInput>
}

const words = (value: string) =>
  value
    .split(",")
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word !== "")

const mentions = (item: Item, list: readonly string[]) => {
  const text = `${item.title}\n${item.description}`.toLowerCase()
  return list.some((word) => text.includes(word))
}

/** Keeps the items whose title or description contains any of the words. */
const include: Filter = {
  name: "include",
  description:
    "Comma-separated words: keeps the items whose title or description mentions any of them.",
  parse: (value) =>
    Effect.succeed((feed: Feed) => {
      const list = words(value)
      if (list.length === 0) return feed
      return { ...feed, items: feed.items.filter((item) => mentions(item, list)) }
    }),
}

/** Drops the items whose title or description contains any of the words. */
const exclude: Filter = {
  name: "exclude",
  description:
    "Comma-separated words: drops the items whose title or description mentions any of them.",
  parse: (value) =>
    Effect.succeed((feed: Feed) => {
      const list = words(value)
      if (list.length === 0) return feed
      return { ...feed, items: feed.items.filter((item) => !mentions(item, list)) }
    }),
}

const span = (name: string, value: string): Effect.Effect<number, InvalidInput> => {
  const seconds = parseSpan(value)
  return seconds === undefined
    ? Effect.fail(
        new InvalidInput({
          message: `${name} must be a duration such as 90, 90s, 10m or 1h30m, not "${value}"`,
        }),
      )
    : Effect.succeed(seconds)
}

const lasting = (keep: (item: Item) => boolean) => (feed: Feed) => ({
  ...feed,
  items: feed.items.filter(keep),
})

/** Keeps the items at least this long, and those whose duration is unknown. */
const min: Filter = {
  name: "min",
  description:
    "A duration such as 90, 90s, 10m or 1h30m: keeps the items at least this long, and those whose duration is unknown.",
  parse: (value) =>
    span("min", value).pipe(
      Effect.map((seconds) => lasting((item) => withinDuration(item, seconds, undefined))),
    ),
}

/** Keeps the items at most this long, and those whose duration is unknown. */
const max: Filter = {
  name: "max",
  description:
    "A duration such as 90, 90s, 10m or 1h30m: keeps the items at most this long, and those whose duration is unknown.",
  parse: (value) =>
    span("max", value).pipe(
      Effect.map((seconds) => lasting((item) => withinDuration(item, undefined, seconds))),
    ),
}

/** Keeps the items published within a span of the feed's render time. */
const since: Filter = {
  name: "since",
  description:
    "A span such as 12h, 7d or 2w: keeps the items published within it, counting back from now. Seconds, or numbers with s, m, h, d or w, such as 1w3d.",
  parse: (value) => {
    const seconds = parseSpan(value)
    if (seconds === undefined)
      return Effect.fail(
        new InvalidInput({
          message: `since must be a span such as 12h, 7d or 2w, not "${value}"`,
        }),
      )
    return Effect.succeed((feed: Feed) => {
      const from = feed.now - seconds * 1000
      return { ...feed, items: feed.items.filter((item) => item.publishedAt >= from) }
    })
  },
}

const oldestFirst = (a: Item, b: Item) => a.publishedAt - b.publishedAt

/** Puts the oldest items the feed holds first; `newest` is the default and changes nothing. */
const order: Filter = {
  name: "order",
  description:
    "newest (the default) or oldest: oldest lists the oldest items the feed still holds first, so with limit it keeps the oldest N.",
  values: ["newest", "oldest"],
  parse: (value) => {
    const wanted = value.trim().toLowerCase()
    if (wanted === "newest") return Effect.succeed((feed: Feed) => feed)
    if (wanted === "oldest")
      return Effect.succeed((feed: Feed) => ({
        ...feed,
        items: feed.items.toSorted(oldestFirst),
      }))
    return Effect.fail(
      new InvalidInput({ message: `order must be newest or oldest, not "${value}"` }),
    )
  },
}

const Count = Schema.NumberFromString.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThan(0)))

/** Keeps the first N items, newest or oldest by `order`, still capped by the format's own limit. */
const limit: Filter = {
  name: "limit",
  description: "Keeps the first N items: the newest, or the oldest with order=oldest.",
  type: "integer",
  parse: (value) =>
    Schema.decodeEffect(Count)(value).pipe(
      Effect.mapError(
        () =>
          new InvalidInput({ message: `limit must be a positive whole number, not "${value}"` }),
      ),
      Effect.map((count) => (feed: Feed) => ({ ...feed, items: feed.items.slice(0, count) })),
    ),
}

/**
 * Every parameter a feed's reader can add to its address, in the order they apply whatever order
 * the address gives them, so `limit` counts from the end `order` puts first. Add one here to
 * support another.
 */
export const filters: readonly Filter[] = [include, exclude, min, max, since, order, limit]

/**
 * The filters in a query string, in a fixed order and without parameters no filter reads, such as
 * `?include=a,b&limit=10`, or "" for none. The same feed gets the same address, for cache keys.
 */
export const filterQuery = (search: URLSearchParams) => {
  const canonical = new URLSearchParams()
  for (const filter of filters) {
    const value = search.get(filter.name)
    if (value !== null) canonical.set(filter.name, value)
  }
  const text = canonical.toString()
  return text === "" ? "" : `?${text}`
}

/** A request's filters, ready to apply, and how to write them back into a feed's address. */
export interface Query {
  readonly apply: Apply
  /** The parameters it read, such as `?include=a,b&limit=10`, or "" for none. */
  readonly search: string
}

/** Reads the filters in a URL's query string, ignoring parameters it doesn't know. */
export const read = (search: URLSearchParams): Effect.Effect<Query, InvalidInput> =>
  Effect.gen(function* () {
    const applied: Apply[] = []
    for (const filter of filters) {
      const value = search.get(filter.name)
      if (value !== null) applied.push(yield* filter.parse(value))
    }
    return {
      apply: (feed: Feed) => applied.reduce((current, next) => next(current), feed),
      search: filterQuery(search),
    }
  })
