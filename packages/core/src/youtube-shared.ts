import { Effect, Schema } from "effect"
import { NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import { decodeEntities } from "./html.ts"
import type { HttpReply } from "./http.ts"
import type { PluginContext, Resolved } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

/** YouTube's generated playlists per channel: long-form uploads, Shorts and livestreams. */
export const lists = { videos: "UULF", shorts: "UUSH", live: "UULV" } as const
export type YouTubeList = keyof typeof lists
export const kinds = { videos: "video", shorts: "short", live: "live" } as const
export const allLists: readonly YouTubeList[] = ["videos", "shorts", "live"]

export const channelPattern = /^UC[\w-]{22}$/
/** Playlist IDs: `PL` for saved playlists, `UU` for a channel's uploads, and YouTube's own lists. */
export const playlistPattern = /^(?:PL|UU|FL|LL|RD|OLAK5uy_)[\w-]+$/
/** The playlists YouTube has a public feed for: saved ones, uploads and music albums. */
export const feedPlaylistPattern = /^(?:PL|UU|OLAK5uy_)[\w-]+$/
export const isPlaylistRef = (ref: string) => playlistPattern.test(ref)
/**
 * Channel handles, with or without their `@`. A bare handle that looks like a channel or playlist
 * ID reads as that ID; the `@` form is always a handle.
 */
export const handlePattern = /^@?[\p{L}\p{M}\p{N}._·-]{1,100}$/u
// Skips the cookie consent interstitial that some regions get instead of the page.
export const pageHeaders = { cookie: "SOCS=CAI", "accept-language": "en" } as const
const hosts = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]

export const channelUrl = (id: string) => `https://www.youtube.com/channel/${id}`
export const playlistUrl = (id: string) => `https://www.youtube.com/playlist?list=${id}`
export const playlistFeedUrl = (id: string) =>
  `https://www.youtube.com/feeds/videos.xml?playlist_id=${id}`
export const playlistId = (channel: string, list: YouTubeList) =>
  `${lists[list]}${channel.slice(2)}`
export const videoUrl = (id: string, list: YouTubeList) =>
  list === "shorts"
    ? `https://www.youtube.com/shorts/${id}`
    : `https://www.youtube.com/watch?v=${id}`

export const videoId = (url: URL) => {
  if (url.hostname === "youtu.be") return url.pathname.slice(1).split("/")[0] || undefined
  if (url.pathname === "/watch") return url.searchParams.get("v") ?? undefined
  return /^\/(?:shorts|live|embed)\/([\w-]+)/.exec(url.pathname)?.[1]
}

/**
 * The playlist a link points at, such as a playlist page or a video shared from one. A watch link
 * counts only for playlists with a public feed: its `list` is often a mix or private likes, and
 * the video still names a channel.
 */
export const playlistRef = (url: URL) => {
  const list = url.searchParams.get("list")
  if (list === null || !playlistPattern.test(list)) return undefined
  if (url.pathname === "/playlist" || url.pathname === "/playlist/") return list
  const watch = url.pathname === "/watch" || url.pathname.startsWith("/embed/")
  return (url.hostname === "youtu.be" || watch) && feedPlaylistPattern.test(list) ? list : undefined
}

/** What every YouTube backend shares, so they can stand in for each other in `fallback()`. */
export const youtubeLinks = {
  id: "youtube",
  name: "YouTube",
  matches: (url: URL) =>
    (url.protocol === "https:" || url.protocol === "http:") &&
    (url.hostname === "youtu.be" || hosts.includes(url.hostname)),
  ref: (url: URL) => {
    const playlist = playlistRef(url)
    if (playlist !== undefined) return playlist
    if (url.hostname === "youtu.be") return undefined
    const handle = /^\/@([^/]+)/.exec(url.pathname)?.[1]
    if (handle !== undefined) {
      const name = decodeURIComponent(handle).toLowerCase()
      if (!handlePattern.test(name)) return undefined
      return channelPattern.test(name) || playlistPattern.test(name) ? `@${name}` : name
    }
    const id =
      url.pathname === "/feeds/videos.xml"
        ? (url.searchParams.get("playlist_id") ?? url.searchParams.get("channel_id"))
        : /^\/channel\/([^/]+)/.exec(url.pathname)?.[1]
    if (id === null || id === undefined) return undefined
    if (url.pathname === "/feeds/videos.xml" && playlistPattern.test(id)) return id
    return channelPattern.test(id) ? id : undefined
  },
  url: (ref: string) => {
    if (channelPattern.test(ref)) return new URL(channelUrl(ref))
    if (playlistPattern.test(ref)) return new URL(playlistUrl(ref))
    if (handlePattern.test(ref))
      return new URL(`https://www.youtube.com/@${encodeURIComponent(ref.replace(/^@/, ""))}`)
    return undefined
  },
} as const

export function failure(response: HttpReply, now: number, what: string) {
  if (response.status === 429 || response.status === 403)
    return new RateLimited({
      message: `YouTube is limiting requests (${response.status} on ${URL.canParse(response.url) ? new URL(response.url).pathname : "?"})`,
      retryAfter: retryAfter(response.headers["retry-after"], now),
    })
  if (response.status === 404) return new NotFound({ message: `${what} not found on YouTube` })
  return new UpstreamError({ message: `YouTube returned ${response.status}` })
}

/** What a backend knows about a video, for `videoItem()`. */
export interface Video {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly author: string
  readonly publishedAt: number
  readonly duration: number | null
  /** The video's thumbnail, or null for YouTube's standard one. */
  readonly image: string | null
  /** `video`, `short` or `live`. */
  readonly kind: string
  /** The link a feed gave the video. Default: its watch page, or its Shorts page for a Short. */
  readonly url?: string
  /** `none`, `upcoming`, `live` or `ended`, from the backends that know it. */
  readonly liveStatus?: string
  /** When an upcoming or live video was scheduled to start, in milliseconds. */
  readonly scheduledStartTime?: number
  readonly language?: string
}

/** Items alike from every backend, so the same video keeps one key, link, kind and date. */
export const videoItem = (video: Video): Item => ({
  key: `youtube:${video.id}`,
  url: video.url ?? videoUrl(video.id, video.kind === "short" ? "shorts" : "videos"),
  title: video.title,
  description: video.description,
  author: video.author,
  publishedAt: video.publishedAt,
  duration: video.duration,
  image: video.image ?? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
  kind: video.kind,
  metadata: {
    youtube: {
      videoId: video.id,
      ...(video.liveStatus === undefined ? {} : { liveStatus: video.liveStatus }),
      ...(video.scheduledStartTime === undefined
        ? {}
        : { scheduledStartTime: video.scheduledStartTime }),
    },
  },
  ...(video.language === undefined ? {} : { language: video.language }),
})

const LiveStatus = Schema.Struct({ youtube: Schema.Struct({ liveStatus: Schema.String }) })

/** An item's `metadata.youtube.liveStatus`, when a backend or step said it. */
export const liveStatus = (item: Item) => {
  const parsed = Schema.decodeUnknownOption(LiveStatus)(item.metadata)
  return parsed._tag === "Some" ? parsed.value.youtube.liveStatus : undefined
}

/** YouTube's cookie consent page or captcha, which servers sometimes get instead of a page. */
export function refusal(response: HttpReply) {
  const url = URL.canParse(response.url) ? new URL(response.url) : undefined
  if (
    url?.hostname === "consent.youtube.com" ||
    /<form[^>]+action="https:\/\/consent\.youtube\.com\//.test(response.text)
  )
    return new UpstreamError({ message: "YouTube answered with its cookie consent page" })
  if (
    (url?.hostname === "www.google.com" && url.pathname.startsWith("/sorry/")) ||
    response.text.includes('class="g-recaptcha"')
  )
    return new UpstreamError({ message: "YouTube answered with a captcha" })
  return undefined
}

/** What YouTube shows, with a 200, for a channel or playlist that doesn't exist. */
const missingPage = /"alertRenderer":\{"type":"ERROR"/

const OEmbed = Schema.fromJsonString(Schema.Struct({ author_url: Schema.String }))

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

const parsePlaylistPage = (html: string, id: string) => {
  const name = meta(html, "og:title")
  const page = meta(html, "og:url")
  if (name === undefined || page === undefined || !page.includes(`list=${id}`)) return undefined
  const image = meta(html, "og:image")
  return { name, image: image?.startsWith("https://") ? image : null }
}

/** How a backend names a channel or playlist whose page YouTube refused, such as with a captcha. */
export interface PageFallbacks {
  readonly channel: (id: string, context: PluginContext) => Effect.Effect<Resolved, EveryRssError>
  /** `pageAnswered` says the playlist's page answered, so a missing playlist is missing. */
  readonly playlist: (
    id: string,
    pageAnswered: boolean,
    context: PluginContext,
  ) => Effect.Effect<Resolved, EveryRssError>
}

/**
 * Finds a channel or playlist from its page, and a video's channel through oEmbed. Without
 * fallbacks, a consent page or captcha fails upstream.
 */
export function resolveFromPages(fallbacks?: PageFallbacks) {
  const resolvePlaylist = Effect.fn("youtube.resolvePlaylist")(function* (
    id: string,
    context: PluginContext,
  ) {
    const response = yield* context.http.get(playlistUrl(id), pageHeaders)
    const page = response.status === 200 ? parsePlaylistPage(response.text, id) : undefined
    if (page !== undefined)
      return { key: id, url: playlistUrl(id), name: page.name, image: page.image, links: [] }
    // YouTube sometimes answers servers with a captcha. The playlist's feed still names it.
    if (fallbacks !== undefined)
      return yield* fallbacks.playlist(
        id,
        response.status === 200 || response.status === 404,
        context,
      )
    const refused = refusal(response)
    if (refused !== undefined) return yield* refused
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Playlist")
    if (missingPage.test(response.text))
      return yield* new NotFound({ message: "Playlist not found on YouTube" })
    return yield* new UpstreamError({ message: "Could not read the YouTube playlist page" })
  })

  return Effect.fn("youtube.resolve")(function* (url: URL, context: PluginContext) {
    const playlist = playlistRef(url)
    if (playlist !== undefined) return yield* resolvePlaylist(playlist, context)
    let page = url
    const video = videoId(url)
    if (video !== undefined) {
      const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(video)}`
      const response = yield* context.http.get(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
      )
      if (response.status !== 200) return yield* failure(response, yield* context.now, "Video")
      const embed = yield* Schema.decodeEffect(OEmbed)(response.text).pipe(
        Effect.mapError(
          () => new UpstreamError({ message: "YouTube returned an unexpected video" }),
        ),
      )
      page = new URL(embed.author_url)
    }
    const response = yield* context.http.get(
      `https://www.youtube.com${page.pathname.replace(/\/(videos|shorts|streams|featured)\/?$/, "")}`,
      pageHeaders,
    )
    const known = /^\/channel\/(UC[\w-]{22})/.exec(page.pathname)?.[1]
    // YouTube sometimes answers servers with a captcha. The channel's feed still names it.
    if (
      fallbacks !== undefined &&
      response.status !== 200 &&
      known !== undefined &&
      response.status !== 404
    )
      return yield* fallbacks.channel(known, context)
    const refused = fallbacks === undefined ? refusal(response) : undefined
    if (refused !== undefined) return yield* refused
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
    const channel = parseChannelPage(response.text)
    if (!channel && missingPage.test(response.text))
      return yield* new NotFound({ message: "Channel not found on YouTube" })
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
}
