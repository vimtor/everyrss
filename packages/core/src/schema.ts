import { Schema } from "effect"

export const Identifier = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/))
export const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
export const JsonObject = Schema.Record(Schema.String, Schema.Json)
export type JsonObject = typeof JsonObject.Type
export const CreateUrl = Schema.Struct({
  url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
}).annotate({ identifier: "CreateUrl", parseOptions: { onExcessProperty: "error" } })
export type CreateUrl = typeof CreateUrl.Type

export const UrlReference = Schema.Union([
  Identifier,
  Schema.String.check(Schema.isMaxLength(2048), Schema.isPattern(/^https?:\/\//i)),
]).annotate({ description: "Registered URL ID or an HTTP(S) URL (including provider aliases)" })

export const Source = Schema.Struct({
  id: Identifier,
  provider: Identifier,
  upstreamKey: Schema.String,
  url: Schema.String,
  name: Name,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
}).annotate({ identifier: "Source" })
export type Source = typeof Source.Type

export const Image = Schema.Struct({ url: Schema.String, width: Schema.Int, height: Schema.Int })
/** Media duration in milliseconds; absent or null means unknown or not applicable. */
export const ItemDuration = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
)

/** Content returned by a backend, before the engine assigns its local ID. */
export const FetchedItem = Schema.Struct({
  upstreamKey: Schema.String,
  sourceId: Identifier,
  url: Schema.String,
  title: Schema.String,
  description: Schema.String.check(Schema.isMaxLength(10000)),
  author: Schema.String,
  publishedAt: Schema.Finite,
  updatedAt: Schema.Finite,
  duration: Schema.optionalKey(Schema.NullOr(ItemDuration)),
  image: Schema.optionalKey(Image),
  metadata: JsonObject,
})
export type FetchedItem = typeof FetchedItem.Type
export const FetchedItems = Schema.Array(FetchedItem)

export const Item = Schema.Struct({
  id: Identifier,
  ...FetchedItem.fields,
})
export type Item = typeof Item.Type
export const Items = Schema.Array(Item)

export const FeedImage = Schema.Struct({ url: Schema.String })

export const FeedDocument = Schema.Struct({
  id: Identifier,
  title: Schema.String,
  description: Schema.String,
  link: Schema.String,
  image: Schema.optionalKey(FeedImage),
  items: Items,
})
export type FeedDocument = typeof FeedDocument.Type

export const CacheEntry = Schema.Struct({
  cacheKey: Schema.String,
  value: Schema.String,
  freshUntil: Schema.Finite,
  updatedAt: Schema.Finite,
})
export type CacheEntry = typeof CacheEntry.Type

export const Principal = Schema.Struct({
  subject: Schema.String,
  role: Schema.Literals(["admin", "anonymous"]),
})
export type Principal = typeof Principal.Type

export const FeedLink = Schema.Struct({
  id: Identifier,
  title: Schema.String,
  formats: Schema.Array(Schema.Struct({ format: Schema.String, path: Schema.String })),
})
export type FeedLink = typeof FeedLink.Type

export const FeedPage = Schema.Struct({
  items: Schema.Array(FeedLink),
  next: Schema.NullOr(Schema.String),
}).annotate({ identifier: "FeedPage" })

export const UrlInfo = Schema.Struct({
  id: Identifier,
  url: Schema.String,
  feeds: Schema.Array(FeedLink),
}).annotate({ identifier: "UrlInfo" })
export type UrlInfo = typeof UrlInfo.Type

export const UrlPage = Schema.Struct({
  items: Schema.Array(UrlInfo),
  next: Schema.NullOr(Schema.String),
}).annotate({ identifier: "UrlPage" })
