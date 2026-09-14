import { DateTime, Effect, Schema } from "effect"
import { ItemDuration, UpstreamError } from "@feedbrew/core"
import type { YouTubeLiveStatus } from "./youtube-shared.ts"

const Video = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optionalKey(
    Schema.Struct({
      liveBroadcastContent: Schema.optionalKey(Schema.Literals(["none", "upcoming", "live"])),
    }),
  ),
  contentDetails: Schema.optionalKey(
    Schema.Struct({ duration: Schema.optionalKey(Schema.String) }),
  ),
  liveStreamingDetails: Schema.optionalKey(
    Schema.Struct({
      actualStartTime: Schema.optionalKey(Schema.DateTimeUtcFromString),
      actualEndTime: Schema.optionalKey(Schema.DateTimeUtcFromString),
      scheduledStartTime: Schema.optionalKey(Schema.DateTimeUtcFromString),
    }),
  ),
})
const Videos = Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Video) }))

const duration = Effect.fn("youtubeAPI.duration")(function* (value: string) {
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,3})?)S)?)?$/.exec(value)
  if (!parts || !parts.slice(1).some((part) => part !== undefined) || value.endsWith("T"))
    return yield* new UpstreamError({ message: "YouTube API returned an invalid duration" })
  const millis = Math.round(
    (Number(parts[1] ?? 0) * 86_400 +
      Number(parts[2] ?? 0) * 3_600 +
      Number(parts[3] ?? 0) * 60 +
      Number(parts[4] ?? 0)) *
      1_000,
  )
  return yield* Schema.decodeEffect(ItemDuration)(millis).pipe(
    Effect.mapError(
      () => new UpstreamError({ message: "YouTube API returned an invalid duration" }),
    ),
  )
})

function liveStatus(video: typeof Video.Type): YouTubeLiveStatus {
  const details = video.liveStreamingDetails
  if (details?.actualEndTime !== undefined) return "ended"
  const broadcast = video.snippet?.liveBroadcastContent
  if (broadcast === "live" || details?.actualStartTime !== undefined) return "live"
  if (broadcast === "upcoming" || details?.scheduledStartTime !== undefined) return "upcoming"
  if (broadcast === "none" && details === undefined) return "none"
  return "unknown"
}

export const parseVideoDetails = Effect.fn("youtubeAPI.videoDetails")(function* (
  text: string,
  ids: readonly string[],
) {
  const result = yield* Schema.decodeEffect(Videos)(text).pipe(
    Effect.mapError(
      () => new UpstreamError({ message: "YouTube API returned invalid video details" }),
    ),
  )
  const requested = new Set(ids)
  const videos = new Map<string, { duration: number | null; liveStatus: YouTubeLiveStatus }>()
  for (const video of result.items) {
    if (!requested.has(video.id) || videos.has(video.id))
      return yield* new UpstreamError({
        message: "YouTube API returned unexpected video identities",
      })
    const details = video.liveStreamingDetails
    if (
      details?.actualStartTime !== undefined &&
      details.actualEndTime !== undefined &&
      DateTime.toEpochMillis(details.actualEndTime) <
        DateTime.toEpochMillis(details.actualStartTime)
    )
      return yield* new UpstreamError({ message: "YouTube API returned invalid broadcast times" })
    const status = liveStatus(video)
    const value = video.contentDetails?.duration
    const parsed = value === undefined ? null : yield* duration(value)
    videos.set(video.id, {
      duration: status === "live" || status === "upcoming" ? null : parsed,
      liveStatus: status,
    })
  }
  return videos
})
