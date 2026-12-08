import { NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import type { HttpReply } from "./http.ts"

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
