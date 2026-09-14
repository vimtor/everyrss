import { DateTime, Schema } from "effect"
import { NotFound, RateLimited, UpstreamError } from "@feedbrew/core"
import type { HttpReply } from "@feedbrew/core"

export const channelPattern = /^UC[a-zA-Z0-9_-]{22}$/
export const YouTubeLiveStatus = Schema.Literals(["unknown", "none", "upcoming", "live", "ended"])
export type YouTubeLiveStatus = typeof YouTubeLiveStatus.Type
export const YouTubeMetadata = Schema.Struct({
  videoId: Schema.String,
  channelId: Schema.String,
  kind: Schema.Literals(["video", "short", "unknown"]),
  liveStatus: Schema.optionalKey(YouTubeLiveStatus),
})

export const isWatchVideo = (url: URL) =>
  url.protocol === "https:" &&
  ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname) &&
  url.pathname === "/watch" &&
  (url.searchParams.get("v")?.trim().length ?? 0) > 0

export const matchesYouTube = (url: URL) =>
  url.protocol === "https:" &&
  ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname) &&
  (/^\/(channel\/|@|c\/|user\/)/.test(url.pathname) || url.pathname === "/feeds/videos.xml")

export const channelFromUrl = (url: URL) =>
  url.pathname === "/feeds/videos.xml"
    ? (url.searchParams.get("channel_id") ?? undefined)
    : url.pathname.match(/^\/channel\/([^/]+)\/?$/)?.[1]

export const canonicalChannel = (id: string, name: string) => ({
  upstreamKey: id,
  url: `https://www.youtube.com/channel/${id}`,
  name,
})

export function youtubeError(response: HttpReply, now: number) {
  if (
    response.status === 429 ||
    (response.status === 403 &&
      /quotaExceeded|rateLimitExceeded|dailyLimitExceeded/.test(response.text))
  ) {
    const retry = response.headers["retry-after"] ?? "60"
    const date = DateTime.make(retry)
    const retryAfter = /^\d+$/.test(retry)
      ? Number(retry) * 1000
      : date._tag === "Some"
        ? Math.max(0, DateTime.toEpochMillis(date.value) - now)
        : 60_000
    return new RateLimited({ message: "YouTube rate limit exceeded", retryAfter })
  }
  if (response.status === 404) return new NotFound({ message: "YouTube channel not found" })
  return new UpstreamError({ message: `YouTube returned ${response.status}` })
}
