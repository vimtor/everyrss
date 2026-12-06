import { DateTime, Effect, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { UpstreamError } from "./errors.ts"
import { definePlugin, filter } from "./plugin.ts"
import type { PluginContext, Provider } from "./plugin.ts"
import type { Item } from "./schema.ts"
import {
  allLists,
  channelUrl,
  failure,
  kinds,
  playlistId,
  videoId,
  videoUrl,
  youtubeLinks,
} from "./youtube-shared.ts"
import type { YouTubeList } from "./youtube-shared.ts"

export { youtubeAPI, type YouTubeAPIOptions } from "./youtube-api.ts"
export type { YouTubeList } from "./youtube-shared.ts"

// Skips the cookie consent interstitial that some regions get instead of the page.
const pageHeaders = { cookie: "SOCS=CAI", "accept-language": "en" }

const Atom = Schema.Struct({
  feed: Schema.Struct({
    title: Schema.optionalKey(Schema.String),
    entry: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          videoId: Schema.String,
          title: Schema.String,
          published: Schema.DateTimeUtcFromString,
          author: Schema.Struct({ name: Schema.String }),
          group: Schema.Struct({
            description: Schema.optionalKey(Schema.String),
            thumbnail: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
          }),
        }),
      ),
    ),
  }),
})
const OEmbed = Schema.fromJsonString(Schema.Struct({ author_url: Schema.String }))

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (_name, path) => path === "feed.entry",
})

const decodeEntities = (value: string) =>
  value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")

const meta = (html: string, property: string) => {
  const value = new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(html)?.[1]
  return value === undefined ? undefined : decodeEntities(value)
}

const parseChannelPage = (html: string) => {
  const id =
    /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(
      html,
    )?.[1] ?? /"externalId":"(UC[\w-]{22})"/.exec(html)?.[1]
  const name = meta(html, "og:title")
  if (id === undefined || name === undefined) return undefined
  const image = meta(html, "og:image")
  return { id, name, image: image?.startsWith("https://") ? image : null, links: sameAs(html) }
}

/**
 * The links in the channel's "More info", from the page's schema.org data. Some pages embed
 * that data as an escaped string, so quotes and slashes may be backslash-escaped.
 */
function sameAs(html: string) {
  const list = /\\?"sameAs\\?":\[([^\]]*)\]/.exec(html)?.[1]
  if (list === undefined) return []
  return [...list.matchAll(/https:(?:\\?\/){2}(?:\\\/|[^"\\\s])+/g)].map((match) =>
    match[0].replaceAll("\\/", "/"),
  )
}

const parsePlaylist = Effect.fn("youtubeRSS.parsePlaylist")(function* (
  text: string,
  list: YouTubeList,
) {
  if (XMLValidator.validate(text) !== true)
    return yield* new UpstreamError({ message: "YouTube returned an invalid feed" })
  const feed = yield* Schema.decodeUnknownEffect(Atom)(parser.parse(text)).pipe(
    Effect.mapError(() => new UpstreamError({ message: "YouTube returned an unexpected feed" })),
  )
  return (feed.feed.entry ?? []).map((entry): Item => ({
    key: `youtube:${entry.videoId}`,
    url: videoUrl(entry.videoId, list),
    title: entry.title,
    description: entry.group.description ?? "",
    author: entry.author.name,
    publishedAt: DateTime.toEpochMillis(entry.published),
    duration: null,
    image: entry.group.thumbnail?.url ?? `https://i.ytimg.com/vi/${entry.videoId}/hqdefault.jpg`,
    kind: kinds[list],
    metadata: { youtube: { videoId: entry.videoId } },
  }))
})

const fromFeed = Effect.fn("youtubeRSS.fromFeed")(function* (id: string, context: PluginContext) {
  const response = yield* context.http.get(
    `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`,
  )
  if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
  if (XMLValidator.validate(response.text) !== true)
    return yield* new UpstreamError({ message: "YouTube returned an invalid feed" })
  const feed = yield* Schema.decodeUnknownEffect(Atom)(parser.parse(response.text)).pipe(
    Effect.mapError(() => new UpstreamError({ message: "YouTube returned an unexpected feed" })),
  )
  const name = feed.feed.title ?? feed.feed.entry?.[0]?.author.name ?? id
  return { key: id, url: channelUrl(id), name, image: null, links: [] }
})

const resolve = Effect.fn("youtubeRSS.resolve")(function* (url: URL, context: PluginContext) {
  let page = url
  const video = videoId(url)
  if (video !== undefined) {
    const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(video)}`
    const response = yield* context.http.get(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
    )
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Video")
    const embed = yield* Schema.decodeEffect(OEmbed)(response.text).pipe(
      Effect.mapError(() => new UpstreamError({ message: "YouTube returned an unexpected video" })),
    )
    page = new URL(embed.author_url)
  }
  const response = yield* context.http.get(
    `https://www.youtube.com${page.pathname.replace(/\/(videos|shorts|streams|featured)\/?$/, "")}`,
    pageHeaders,
  )
  const known = /^\/channel\/(UC[\w-]{22})/.exec(page.pathname)?.[1]
  // YouTube sometimes answers servers with a captcha. The channel's feed still names it.
  if (response.status !== 200 && known !== undefined && response.status !== 404)
    return yield* fromFeed(known, context)
  if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
  const channel = parseChannelPage(response.text)
  if (!channel)
    return yield* new UpstreamError({ message: "Could not read the YouTube channel page" })
  return {
    key: channel.id,
    url: channelUrl(channel.id),
    name: channel.name,
    image: channel.image,
    links: channel.links,
  }
})

export interface YouTubeRSSOptions {
  /** Which of a channel's lists to fetch. Each list is one request per refresh. Default: all. */
  readonly lists?: readonly YouTubeList[]
}

/** YouTube channels through their public feeds: no API key, the latest 15 videos per list. */
export function youtubeRSS(options: YouTubeRSSOptions = {}) {
  const selected = options.lists ?? allLists
  const fetchList = Effect.fn("youtubeRSS.fetchList")(function* (
    channel: string,
    list: YouTubeList,
    context: PluginContext,
  ) {
    const response = yield* context.http.get(
      `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId(channel, list)}`,
    )
    // A channel that never posted to a list has no playlist for it.
    if (response.status === 404) return []
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
    return yield* parsePlaylist(response.text, list)
  })
  const provider: Provider = {
    ...youtubeLinks,
    resolve,
    fetch: (source, context) =>
      Effect.forEach(selected, (list) => fetchList(source.key, list, context), {
        concurrency: "unbounded",
      }).pipe(
        Effect.map((results) => {
          const items = results.flat()
          // The channel's name follows what its latest video says.
          return items[0] ? { items, name: items[0].author } : { items }
        }),
      ),
  }
  return definePlugin({ id: "youtube-rss", providers: [provider] })
}

export interface HideShortsOptions {
  /** What to do with YouTube items not known to be a video, Short or livestream. Default: keep. */
  readonly unknown?: "keep" | "drop"
}

/** Hides YouTube Shorts. Items from other providers pass through. */
export const hideShorts = (options: HideShortsOptions = {}) =>
  filter(
    (item, source) =>
      source.provider !== "youtube" ||
      (item.kind !== "short" &&
        (options.unknown !== "drop" || item.kind === "video" || item.kind === "live")),
    { id: "hide-shorts" },
  )

export interface HideLiveStreamsOptions {
  /** Recordings of finished livestreams. Upcoming and live ones are always hidden. Default: hide. */
  readonly replays?: "hide" | "keep"
}

const LiveStatus = Schema.Struct({ youtube: Schema.Struct({ liveStatus: Schema.String }) })
const liveStatus = (item: Item) => {
  const parsed = Schema.decodeUnknownOption(LiveStatus)(item.metadata)
  return parsed._tag === "Some" ? parsed.value.youtube.liveStatus : undefined
}

/** Hides upcoming and live YouTube streams, and finished ones unless `replays: "keep"`. */
export const hideLiveStreams = (options: HideLiveStreamsOptions = {}) =>
  filter(
    (item, source) => {
      if (source.provider !== "youtube") return true
      const status = liveStatus(item)
      if (status === "upcoming" || status === "live") return false
      const replay = status === "ended" || (item.kind === "live" && status === undefined)
      return !replay || options.replays === "keep"
    },
    { id: "hide-live-streams" },
  )
