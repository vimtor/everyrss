import { DateTime, Effect, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import type { HttpReply } from "./http.ts"
import { definePlugin, filter } from "./plugin.ts"
import type { PluginContext, Provider } from "./plugin.ts"
import type { Item, Source } from "./schema.ts"

/** YouTube's generated playlists per channel: long-form uploads, Shorts and livestreams. */
const lists = { videos: "UULF", shorts: "UUSH", live: "UULV" } as const
export type YouTubeList = keyof typeof lists
const kinds = { videos: "video", shorts: "short", live: "live" } as const

const channelPattern = /^UC[\w-]{22}$/
const hosts = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]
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
const Thumbnail = Schema.optionalKey(Schema.Struct({ url: Schema.String }))
const Channels = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          snippet: Schema.Struct({
            title: Schema.String,
            thumbnails: Schema.optionalKey(Schema.Struct({ high: Thumbnail, default: Thumbnail })),
          }),
        }),
      ),
    ),
  }),
)

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (_name, path) => path === "feed.entry",
})

function failure(response: HttpReply, now: number, what: string) {
  if (response.status === 429 || response.status === 403)
    return new RateLimited({
      message: `YouTube is limiting requests (${response.status} on ${URL.canParse(response.url) ? new URL(response.url).pathname : "?"})`,
      retryAfter: retryAfter(response.headers["retry-after"], now),
    })
  if (response.status === 404) return new NotFound({ message: `${what} not found on YouTube` })
  return new UpstreamError({ message: `YouTube returned ${response.status}` })
}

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

export const parseChannelPage = (html: string) => {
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

export const parsePlaylist = Effect.fn("youtube.parsePlaylist")(function* (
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
    url:
      list === "shorts"
        ? `https://www.youtube.com/shorts/${entry.videoId}`
        : `https://www.youtube.com/watch?v=${entry.videoId}`,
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

const videoId = (url: URL) => {
  if (url.hostname === "youtu.be") return url.pathname.slice(1).split("/")[0] || undefined
  if (url.pathname === "/watch") return url.searchParams.get("v") ?? undefined
  return /^\/(?:shorts|live|embed)\/([\w-]+)/.exec(url.pathname)?.[1]
}

const channelUrl = (id: string) => `https://www.youtube.com/channel/${id}`

const fromFeed = Effect.fn("youtube.fromFeed")(function* (id: string, context: PluginContext) {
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

/** A handle through the YouTube Data API, for when the channel page is behind a captcha. */
const fromApi = Effect.fn("youtube.fromApi")(function* (
  handle: string,
  apiKey: string,
  context: PluginContext,
) {
  const response = yield* context.http.get(
    `https://www.googleapis.com/youtube/v3/channels?part=snippet&forHandle=${encodeURIComponent(handle)}&key=${encodeURIComponent(apiKey)}`,
  )
  if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
  const result = yield* Schema.decodeEffect(Channels)(response.text).pipe(
    Effect.mapError(() => new UpstreamError({ message: "YouTube returned an unexpected channel" })),
  )
  const channel = result.items?.[0]
  if (channel === undefined || !channelPattern.test(channel.id))
    return yield* new NotFound({ message: "Channel not found on YouTube" })
  const thumbnails = channel.snippet.thumbnails
  const image = thumbnails?.high?.url ?? thumbnails?.default?.url
  return {
    key: channel.id,
    url: channelUrl(channel.id),
    name: channel.snippet.title,
    image: image?.startsWith("https://") ? image : null,
    links: [],
  }
})

const resolve = Effect.fn("youtube.resolve")(function* (
  url: URL,
  context: PluginContext,
  apiKey: string | undefined,
) {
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
  // A handle has no feed of its own, but the Data API can look it up.
  const handle = /^\/(@[^/]+)/.exec(page.pathname)?.[1]
  const fallback = apiKey !== undefined && handle !== undefined && response.status !== 404
  if (response.status !== 200)
    return yield* fallback
      ? fromApi(decodeURIComponent(handle), apiKey, context)
      : failure(response, yield* context.now, "Channel")
  const channel = parseChannelPage(response.text)
  if (!channel && fallback) return yield* fromApi(decodeURIComponent(handle), apiKey, context)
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

export interface YouTubeOptions {
  /** Which of a channel's lists to fetch. Each list is one request per refresh. Default: all. */
  readonly lists?: readonly YouTubeList[]
  /**
   * A YouTube Data API key, used only to look up a handle when YouTube answers the channel page
   * with a captcha. Optional: everything else uses public feeds.
   */
  readonly apiKey?: string
}

/** YouTube channels through their public feeds. An API key is an optional fallback. */
export function youtube(options: YouTubeOptions = {}) {
  const selected = options.lists ?? (["videos", "shorts", "live"] as const)
  const fetchList = Effect.fn("youtube.fetchList")(function* (
    source: Source,
    list: YouTubeList,
    context: PluginContext,
  ) {
    const response = yield* context.http.get(
      `https://www.youtube.com/feeds/videos.xml?playlist_id=${lists[list]}${source.key.slice(2)}`,
    )
    // A channel that never posted to a list has no playlist for it.
    if (response.status === 404) return []
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
    return yield* parsePlaylist(response.text, list)
  })
  const provider: Provider = {
    id: "youtube",
    matches: (url) =>
      (url.protocol === "https:" || url.protocol === "http:") &&
      (url.hostname === "youtu.be" || hosts.includes(url.hostname)),
    ref: (url) => {
      if (url.hostname === "youtu.be") return undefined
      const handle = /^\/(@[^/]+)/.exec(url.pathname)?.[1]
      if (handle !== undefined) return decodeURIComponent(handle).toLowerCase()
      const id =
        url.pathname === "/feeds/videos.xml"
          ? url.searchParams.get("channel_id")
          : /^\/channel\/([^/]+)/.exec(url.pathname)?.[1]
      return id && channelPattern.test(id) ? id : undefined
    },
    url: (ref) => {
      if (channelPattern.test(ref)) return new URL(channelUrl(ref))
      if (/^@[^/?#\s]{1,100}$/.test(ref))
        return new URL(`https://www.youtube.com/@${encodeURIComponent(ref.slice(1))}`)
      return undefined
    },
    resolve: (url, context) => resolve(url, context, options.apiKey),
    fetch: (source, context) =>
      Effect.forEach(selected, (list) => fetchList(source, list, context), {
        concurrency: "unbounded",
      }).pipe(
        Effect.map((results) => {
          const items = results.flat()
          return { items, ...(items[0] ? { name: items[0].author } : {}) }
        }),
      ),
  }
  return definePlugin({ id: "youtube", providers: [provider] })
}

export const hideShorts = () => filter((item) => item.kind !== "short", { id: "hide-shorts" })
export const hideLiveStreams = () =>
  filter((item) => item.kind !== "live", { id: "hide-live-streams" })
