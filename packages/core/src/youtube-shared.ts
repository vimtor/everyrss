import { NotFound, RateLimited, retryAfter, UpstreamError } from "./errors.ts"
import type { HttpReply } from "./http.ts"

/** YouTube's generated playlists per channel: long-form uploads, Shorts and livestreams. */
export const lists = { videos: "UULF", shorts: "UUSH", live: "UULV" } as const
export type YouTubeList = keyof typeof lists
export const kinds = { videos: "video", shorts: "short", live: "live" } as const
export const allLists: readonly YouTubeList[] = ["videos", "shorts", "live"]

export const channelPattern = /^UC[\w-]{22}$/
// Skips the cookie consent interstitial that some regions get instead of the page.
export const pageHeaders = { cookie: "SOCS=CAI", "accept-language": "en" } as const
const hosts = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]

export const channelUrl = (id: string) => `https://www.youtube.com/channel/${id}`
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

/** What every YouTube backend shares, so they can stand in for each other in `fallback()`. */
export const youtubeLinks = {
  id: "youtube",
  name: "YouTube",
  matches: (url: URL) =>
    (url.protocol === "https:" || url.protocol === "http:") &&
    (url.hostname === "youtu.be" || hosts.includes(url.hostname)),
  ref: (url: URL) => {
    if (url.hostname === "youtu.be") return undefined
    const handle = /^\/(@[^/]+)/.exec(url.pathname)?.[1]
    if (handle !== undefined) return decodeURIComponent(handle).toLowerCase()
    const id =
      url.pathname === "/feeds/videos.xml"
        ? url.searchParams.get("channel_id")
        : /^\/channel\/([^/]+)/.exec(url.pathname)?.[1]
    return id && channelPattern.test(id) ? id : undefined
  },
  url: (ref: string) => {
    if (channelPattern.test(ref)) return new URL(channelUrl(ref))
    if (/^@[^/?#\s]{1,100}$/.test(ref))
      return new URL(`https://www.youtube.com/@${encodeURIComponent(ref.slice(1))}`)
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
