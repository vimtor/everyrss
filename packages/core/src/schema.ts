import { Option, Schema } from "effect"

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
  /** Provider-defined, such as a podcast episode's audio under `enclosure` (see `Enclosure`). */
  metadata: JsonObject,
})
export type Item = typeof Item.Type

/** Bytes, as a number or as the digits RSS feeds write. */
const EnclosureLength = Schema.Union([
  Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  Schema.String.pipe(Schema.check(Schema.isPattern(/^\d+$/))),
])

/** The audio or video file an item carries under `item.metadata.enclosure`, such as a podcast
 * episode's, for formats with enclosures and `Filter.duplicates()`. */
export const Enclosure = Schema.Struct({
  url: Schema.NonEmptyString,
  /** A MIME type, such as `audio/mpeg`. */
  type: Schema.optionalKey(Schema.String),
  length: Schema.optionalKey(EnclosureLength),
})
export type Enclosure = typeof Enclosure.Type

const LooseEnclosure = Schema.Struct({
  url: Schema.NonEmptyString,
  type: Schema.optionalKey(Schema.Unknown),
  length: Schema.optionalKey(Schema.Unknown),
})

/** An enclosure from `item.metadata.enclosure` or an RSS tag's attributes, with its length as a
 * number. Leaves out a type or length it can't read, and is undefined without a URL. */
export function toEnclosure(value: unknown): Enclosure | undefined {
  const found = Schema.decodeUnknownOption(LooseEnclosure)(value)
  if (Option.isNone(found)) return undefined
  const { url, type, length } = found.value
  const bytes = typeof length === "string" ? length.trim() : length
  return {
    url,
    ...(typeof type === "string" && type !== "" ? { type } : {}),
    ...(Schema.is(EnclosureLength)(bytes) ? { length: Number(bytes) } : {}),
  }
}

/** One chapter under `item.metadata.chapters`: where it starts, in milliseconds, and its title. */
export const Chapter = Schema.Struct({
  start: Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  title: Schema.NonEmptyString,
})
export type Chapter = typeof Chapter.Type

/** An item's chapters, as `Transform.chapters()` or a provider puts them under
 * `item.metadata.chapters`, or none when there are none or they aren't chapters. */
export function toChapters(value: unknown): readonly Chapter[] {
  const found = Schema.decodeUnknownOption(Schema.Array(Chapter))(value)
  return Option.getOrElse(found, () => [])
}

/** A chapters file a podcast links with `podcast:chapters`, under `item.metadata.podcastChapters`. */
export const ChaptersFile = Schema.Struct({
  url: Schema.NonEmptyString,
  /** A MIME type, such as `application/json+chapters`. */
  type: Schema.optionalKey(Schema.String),
})
export type ChaptersFile = typeof ChaptersFile.Type

/** A chapters file from `item.metadata.podcastChapters` or a tag's attributes, if it has a URL. */
export function toChaptersFile(value: unknown): ChaptersFile | undefined {
  const found = Schema.decodeUnknownOption(
    Schema.Struct({ url: Schema.NonEmptyString, type: Schema.optionalKey(Schema.Unknown) }),
  )(value)
  if (Option.isNone(found)) return undefined
  const { url, type } = found.value
  return typeof type === "string" && type !== "" ? { url, type } : { url }
}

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
