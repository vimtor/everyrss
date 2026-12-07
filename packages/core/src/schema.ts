import { Schema } from "effect"

export const JsonObject = Schema.Record(Schema.String, Schema.Json)
export type JsonObject = typeof JsonObject.Type

export const Item = Schema.Struct({
  /** Provider-scoped identity, such as `youtube:dQw4w9WgXcQ`. */
  key: Schema.String,
  url: Schema.String,
  title: Schema.String,
  description: Schema.String,
  author: Schema.String,
  publishedAt: Schema.Finite,
  /** Milliseconds, or null when the provider doesn't say. */
  duration: Schema.NullOr(Schema.Finite),
  /** A language tag the provider reports, such as `en`, `es` or `en-US`. */
  language: Schema.optionalKey(Schema.String),
  image: Schema.NullOr(Schema.String),
  /** Provider-defined, such as `video`, `short`, `live` or `episode`. */
  kind: Schema.String,
  metadata: JsonObject,
})
export type Item = typeof Item.Type

export const Source = Schema.Struct({
  /** `provider:key`, such as `youtube:UCYO_jab_esuFRV4b17AJtAw`. */
  id: Schema.String,
  provider: Schema.String,
  key: Schema.String,
  url: Schema.String,
  name: Schema.String,
  image: Schema.NullOr(Schema.String),
  /** Links the source publishes about itself, such as its podcast on Spotify. */
  links: Schema.Array(Schema.String),
})
export type Source = typeof Source.Type

/** A source with its retained upstream items and its feed after every step ran. */
export interface StoredSource extends Source {
  readonly items: readonly Item[]
  readonly feed: readonly Item[] | null
  /** Cache validators from the last refresh, such as ETags by URL, for conditional requests. */
  readonly validators: Readonly<Record<string, string>>
  readonly refreshedAt: number | null
  readonly createdAt: number
}

/** What a format renders: one source's feed or a custom feed of several. */
export interface Feed {
  readonly title: string
  readonly description: string
  /** The page the feed is about, such as the channel. */
  readonly link: string
  readonly image: string | null
  readonly items: readonly Item[]
  /** The sources in the feed: one for a source's own feed, any number for a custom feed. */
  readonly sources: readonly Source[]
  /** Feed paths for the source's links that another provider supports, such as `spotify/4JH4tybY1zX6e5hjCwU6gF`. */
  readonly related: readonly string[]
  readonly selfUrl: string
  readonly now: number
}
