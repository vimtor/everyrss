import { Effect, Schema } from "effect"
import { InvalidInput } from "./errors.ts"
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

const Count = Schema.NumberFromString.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThan(0)))

/** Keeps the newest N items, still capped by the format's own limit. */
const limit: Filter = {
  name: "limit",
  description: "Keeps the newest N items.",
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

/** Every parameter a feed's reader can add to its address. Add one here to support another. */
export const filters: readonly Filter[] = [include, exclude, limit]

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
    const canonical = new URLSearchParams()
    for (const filter of filters) {
      const value = search.get(filter.name)
      if (value === null) continue
      applied.push(yield* filter.parse(value))
      canonical.set(filter.name, value)
    }
    return {
      apply: (feed: Feed) => applied.reduce((current, next) => next(current), feed),
      search: applied.length === 0 ? "" : `?${canonical.toString()}`,
    }
  })
