import { Effect, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import type { HttpReply } from "./http.ts"
import { definePlugin } from "./plugin-core.ts"
import type { PluginContext, Provider } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

const idPattern = /^\d{1,15}$/
/** `/us/podcast/some-show/id1234567890`, also with an episode's `?i=` id or no country. */
const showLink = /^\/(?:[a-z]{2}\/)?podcast\/(?:[^/]+\/)*id(\d+)\/?$/i

const showId = (url: URL) => showLink.exec(url.pathname)?.[1]
const showUrl = (id: string) => `https://podcasts.apple.com/us/podcast/id${id}`
const lookupUrl = (id: string) => `https://itunes.apple.com/lookup?id=${id}&entity=podcast`

const Lookup = Schema.fromJsonString(
  Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        collectionId: Schema.optionalKey(Schema.Finite),
        collectionName: Schema.optionalKey(Schema.String),
        trackName: Schema.optionalKey(Schema.String),
        feedUrl: Schema.optionalKey(Schema.String),
        artworkUrl600: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
)

/** A tag's text. A tag repeated with and without its namespace, like `title` and `itunes:title`, is an array. */
const Value = Schema.Union([Schema.String, Schema.Struct({ "#text": Schema.String })])
const Text = Schema.Union([Value, Schema.Array(Value)])
const text = (value: typeof Text.Type | undefined) => {
  const first = Array.isArray(value) ? value[0] : value
  return first === undefined ? undefined : typeof first === "string" ? first : first["#text"]
}

const entities: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
}
const entity = (name: string) => {
  if (!name.startsWith("#")) return entities[name.toLowerCase()]
  const hex = name[1] === "x" || name[1] === "X"
  const code = hex ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : undefined
}
const decodeEntities = (value: string) =>
  value.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (match, name: string) => entity(name) ?? match)

/** Podcast show notes are HTML, and everyrss descriptions are text. */
function plain(value: string | undefined) {
  if (value === undefined) return undefined
  const markup = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
  return decodeEntities(markup)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

const Artwork = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  href: Schema.optionalKey(Schema.String),
})
const artwork = (images: readonly (typeof Artwork.Type)[] | undefined) => {
  const found = images?.find((image) => image.href) ?? images?.[0]
  return found?.href || found?.url || undefined
}

const Enclosure = Schema.Struct({
  url: Schema.String,
  type: Schema.optionalKey(Schema.String),
  length: Schema.optionalKey(Schema.String),
})

const Episode = Schema.Struct({
  title: Schema.optionalKey(Text),
  link: Schema.optionalKey(Schema.String),
  guid: Schema.optionalKey(Text),
  description: Schema.optionalKey(Text),
  encoded: Schema.optionalKey(Text),
  pubDate: Schema.optionalKey(Schema.String),
  published: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(Schema.String),
  duration: Schema.optionalKey(Schema.String),
  enclosure: Schema.optionalKey(Schema.Array(Enclosure)),
  image: Schema.optionalKey(Schema.Array(Artwork)),
})
const Channel = Schema.Struct({
  title: Schema.optionalKey(Text),
  author: Schema.optionalKey(Text),
  image: Schema.optionalKey(Schema.Array(Artwork)),
  item: Schema.optionalKey(Schema.Array(Episode)),
})
const Rss = Schema.Struct({ rss: Schema.Struct({ channel: Channel }) })

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  // Some feeds write punctuation as entities, like `&#8217;` or `&#38;` in a title or a URL.
  htmlEntities: true,
  isArray: (_name, path) =>
    path === "rss.channel.item" ||
    path === "rss.channel.image" ||
    path === "rss.channel.item.image" ||
    path === "rss.channel.item.enclosure",
})

/** `01:26:40`, `53:28` and `3600` all become milliseconds. */
function duration(value: string | undefined) {
  if (value === undefined || value.trim() === "") return null
  const parts = value.trim().split(":").map(Number)
  if (parts.length === 0 || parts.length > 3 || parts.some((part) => !Number.isFinite(part)))
    return null
  const [first = 0, second = 0, third = 0] = parts
  const seconds =
    parts.length === 3
      ? first * 3600 + second * 60 + third
      : parts.length === 2
        ? first * 60 + second
        : first
  return Math.round(seconds * 1000)
}

function failure(response: HttpReply, now: number) {
  if (response.status === 429 || response.status === 403)
    return new RateLimited({
      message: "Apple Podcasts is limiting requests",
      retryAfter: retryAfter(response.headers["retry-after"], now),
    })
  return new UpstreamError({ message: `Apple Podcasts returned ${response.status}` })
}

/** Apple Podcasts shows through Apple's public lookup API, then the show's own public feed. */
export function applePodcasts() {
  const lookup = Effect.fn("applePodcasts.lookup")(function* (id: string, context: PluginContext) {
    const response = yield* context.http.get(lookupUrl(id))
    if (response.status !== 200) return yield* failure(response, yield* context.now)
    const result = yield* Schema.decodeEffect(Lookup)(response.text).pipe(
      Effect.mapError(
        () => new UpstreamError({ message: "Apple Podcasts returned unexpected data" }),
      ),
    )
    const show = result.results[0]
    if (show === undefined)
      return yield* new NotFound({ message: "Show not found on Apple Podcasts" })
    // Shows Apple streams itself, without a public feed, have nothing for us to read.
    if (!show.feedUrl)
      return yield* new NotFound({
        message: `${show.collectionName ?? show.trackName ?? "This show"} has no public feed on Apple Podcasts`,
      })
    return {
      key: String(show.collectionId ?? id),
      name: show.collectionName || show.trackName || id,
      image: show.artworkUrl600 || null,
      feedUrl: show.feedUrl,
    }
  })

  const provider: Provider = {
    id: "apple",
    name: "Apple Podcasts",
    retain: 50,
    matches: (url) =>
      url.protocol === "https:" &&
      (url.hostname === "podcasts.apple.com" || url.hostname === "www.podcasts.apple.com") &&
      showId(url) !== undefined,
    ref: (url) => showId(url),
    url: (ref) => (idPattern.test(ref) ? new URL(showUrl(ref)) : undefined),
    resolve: Effect.fn("applePodcasts.resolve")(function* (url, context) {
      const id = showId(url)
      if (id === undefined)
        return yield* new NotFound({ message: "Not an Apple Podcasts show or episode link" })
      const show = yield* lookup(id, context)
      return {
        key: show.key,
        url: showUrl(show.key),
        name: show.name,
        image: show.image,
      }
    }),
    fetch: Effect.fn("applePodcasts.fetch")(function* (source, context) {
      const show = yield* lookup(source.key, context)
      const etag = source.validators[show.feedUrl]
      const response = yield* context.http.get(
        show.feedUrl,
        etag === undefined ? {} : { "if-none-match": etag },
      )
      if (response.status === 304) return { items: [], notModified: true }
      if (response.status !== 200) return yield* failure(response, yield* context.now)
      if (XMLValidator.validate(response.text) !== true)
        return yield* new UpstreamError({ message: "The podcast returned an invalid feed" })
      const feed = yield* Schema.decodeUnknownEffect(Rss)(parser.parse(response.text)).pipe(
        Effect.mapError(
          () => new UpstreamError({ message: "The podcast returned an unexpected feed" }),
        ),
      )
      const channel = feed.rss.channel
      const author = text(channel.author) || show.name
      const image = artwork(channel.image) ?? show.image
      const items = (channel.item ?? []).map((episode): Item => {
        const audio = episode.enclosure?.[0]
        // An enclosure without a URL is not audio to keep.
        const enclosure = audio?.url ? audio : undefined
        const id = text(episode.guid) || enclosure?.url || episode.link || show.feedUrl
        return {
          key: `apple:${id}`,
          url: episode.link || enclosure?.url || showUrl(show.key),
          title: text(episode.title) || "Untitled",
          description: plain(text(episode.encoded) || text(episode.description)) ?? "",
          author,
          publishedAt: Date.parse(episode.pubDate || episode.published || episode.date || "") || 0,
          duration: duration(episode.duration),
          image: artwork(episode.image) ?? image,
          kind: "episode",
          metadata:
            enclosure === undefined
              ? {}
              : {
                  enclosure: {
                    url: enclosure.url,
                    ...(enclosure.type === undefined ? {} : { type: enclosure.type }),
                    ...(enclosure.length === undefined ? {} : { length: enclosure.length }),
                  },
                },
        }
      })
      const next = response.headers.etag
      return {
        items,
        validators: next === undefined ? {} : { [show.feedUrl]: next },
      }
    }),
  }
  return definePlugin({ id: "apple-podcasts", providers: [provider] })
}
