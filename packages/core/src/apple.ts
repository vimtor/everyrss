import { Effect, Option, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import { htmlToText } from "./html.ts"
import type { HttpReply } from "./http.ts"
import { definePlugin } from "./plugin-core.ts"
import type { PluginContext, Provider } from "./plugin-core.ts"
import { parseNormalPlayTime } from "./chapters.ts"
import { toChaptersFile, toEnclosure } from "./schema.ts"
import type { Chapter, Enclosure, Item } from "./schema.ts"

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

/** Podcast show notes are HTML, and everyrss descriptions are text. */
const plain = (value: string | undefined) => (value === undefined ? undefined : htmlToText(value))

const Artwork = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  href: Schema.optionalKey(Schema.String),
})
const artwork = (images: readonly (typeof Artwork.Type)[] | undefined) => {
  const found = images?.find((image) => image.href) ?? images?.[0]
  return found?.href || found?.url || undefined
}

const FeedEpisode = Schema.Struct({
  title: Schema.optionalKey(Text),
  link: Schema.optionalKey(Schema.String),
  guid: Schema.optionalKey(Text),
  description: Schema.optionalKey(Text),
  encoded: Schema.optionalKey(Text),
  pubDate: Schema.optionalKey(Schema.String),
  published: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(Schema.String),
  duration: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Text),
  enclosure: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  image: Schema.optionalKey(Schema.Array(Artwork)),
  /** `podcast:chapters`, linking a chapters file, and `psc:chapters`, listing them inline. */
  chapters: Schema.optionalKey(Schema.Array(Schema.Unknown)),
})
const Channel = Schema.Struct({
  title: Schema.optionalKey(Text),
  author: Schema.optionalKey(Text),
  language: Schema.optionalKey(Text),
  image: Schema.optionalKey(Schema.Array(Artwork)),
  item: Schema.optionalKey(Schema.Array(FeedEpisode)),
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
    path === "rss.channel.item.enclosure" ||
    path === "rss.channel.item.chapters" ||
    path === "rss.channel.item.chapters.chapter",
})

const SimpleChapters = Schema.Struct({
  chapter: Schema.Array(
    Schema.Struct({ start: Schema.String, title: Schema.optionalKey(Schema.String) }),
  ),
})

/** Chapters a feed lists inline with Podlove Simple Chapters, in order, or none. */
function simpleChapters(tags: readonly unknown[]): readonly Chapter[] {
  for (const tag of tags) {
    const found = Schema.decodeUnknownOption(SimpleChapters)(tag)
    if (Option.isNone(found)) continue
    const chapters = found.value.chapter.flatMap((chapter): Chapter[] => {
      const start = parseNormalPlayTime(chapter.start)
      const title = chapter.title?.trim()
      return start === undefined || !title ? [] : [{ start, title }]
    })
    return chapters.toSorted((a, b) => a.start - b.start)
  }
  return []
}

/** What an episode says about its chapters: a file it links, its inline chapters, or both. */
const episodeChapters = (tags: readonly unknown[] = []) => {
  const file = tags.map(toChaptersFile).find((found) => found !== undefined)
  const chapters = simpleChapters(tags)
  return {
    ...(file === undefined ? {} : { podcastChapters: file }),
    ...(chapters.length === 0 ? {} : { chapters }),
  }
}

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

/** What every Apple Podcasts backend shares, so they can stand in for each other in `fallback()`. */
const appleLinks = {
  id: "apple",
  name: "Apple Podcasts",
  retain: 50,
  matches: (url: URL) =>
    url.protocol === "https:" &&
    (url.hostname === "podcasts.apple.com" || url.hostname === "www.podcasts.apple.com") &&
    showId(url) !== undefined,
  ref: (url: URL) => showId(url),
  url: (ref: string) => (idPattern.test(ref) ? new URL(showUrl(ref)) : undefined),
} as const

interface Episode {
  /** The feed's guid for the episode, or another stand-in when it has none. */
  readonly id: string
  /** The episode's web page, as its feed links it. */
  readonly link: string | undefined
  readonly title: string | undefined
  readonly description: string
  readonly author: string
  readonly publishedAt: number
  readonly duration: number | null
  readonly image: string | null
  readonly enclosure: Enclosure | undefined
  readonly chapters?: ReturnType<typeof episodeChapters>
  readonly language: string | undefined
}

/** The audio file an item carries, which stays with its episode whatever its key. */
const audioOf = (item: Item) => toEnclosure(item.metadata.enclosure)?.url

/** Items alike from every backend, so the same episode keeps one key and one link. */
const episodeItem = (show: string, episode: Episode): Item => ({
  key: `apple:${episode.id}`,
  url: episode.link || episode.enclosure?.url || showUrl(show),
  title: episode.title || "Untitled",
  description: episode.description,
  author: episode.author,
  publishedAt: episode.publishedAt,
  duration: episode.duration,
  image: episode.image,
  kind: "episode",
  metadata: {
    ...(episode.enclosure === undefined ? {} : { enclosure: episode.enclosure }),
    ...episode.chapters,
  },
  ...(episode.language ? { language: episode.language } : {}),
})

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
    ...appleLinks,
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
      // The podcast's own host failing or refusing us says nothing about Apple, or other shows.
      if (response.status !== 200)
        return yield* new UpstreamError({
          message: `The podcast's feed returned ${response.status}`,
        })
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
      const showLanguage = text(channel.language)?.trim()
      const items = (channel.item ?? []).map((episode) => {
        // An enclosure without a URL is not audio to keep.
        const enclosure = toEnclosure(episode.enclosure?.[0])
        return episodeItem(show.key, {
          id: text(episode.guid) || enclosure?.url || episode.link || show.feedUrl,
          link: episode.link,
          title: text(episode.title),
          description: plain(text(episode.encoded) || text(episode.description)) ?? "",
          author,
          publishedAt: Date.parse(episode.pubDate || episode.published || episode.date || "") || 0,
          duration: duration(episode.duration),
          image: artwork(episode.image) ?? image,
          enclosure,
          chapters: episodeChapters(episode.chapters),
          language: text(episode.language)?.trim() || showLanguage,
        })
      })
      // The same audio under another key is the same episode: feeds sometimes change their guids,
      // and Apple can know an episode by another guid than its feed does.
      const keys = new Set(items.map((item) => item.key))
      const audio = new Set(items.map(audioOf))
      const removed = source.items
        .filter((item) => !keys.has(item.key) && audioOf(item) !== undefined)
        .filter((item) => audio.has(audioOf(item)))
        .map((item) => item.key)
      const next = response.headers.etag
      return {
        items,
        validators: next === undefined ? {} : { [show.feedUrl]: next },
        ...(removed.length === 0 ? {} : { removed }),
      }
    }),
  }
  return definePlugin({ id: "apple-podcasts", providers: [provider] })
}
