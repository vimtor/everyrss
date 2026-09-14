import { DateTime, Effect, Schema } from "effect"
import { definePlugin, InvalidInput, NotFound, UpstreamError } from "@feedbrew/core"
import type { FetchedItem, PluginContext } from "@feedbrew/core"
import { parseVideoDetails } from "./youtube-video.ts"
import {
  canonicalChannel,
  channelFromUrl,
  channelPattern,
  matchesYouTube,
  youtubeError,
  YouTubeMetadata,
} from "./youtube-shared.ts"

const Thumbnail = Schema.Struct({
  url: Schema.String.check(
    Schema.makeFilter((value) => URL.canParse(value) && new URL(value).protocol === "https:"),
  ),
})
const Channels = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String.check(Schema.isPattern(channelPattern)),
        snippet: Schema.Struct({
          title: Schema.String,
          thumbnails: Schema.optionalKey(
            Schema.Struct({
              high: Schema.optionalKey(Thumbnail),
              medium: Schema.optionalKey(Thumbnail),
              default: Schema.optionalKey(Thumbnail),
            }),
          ),
        }),
        contentDetails: Schema.Struct({
          relatedPlaylists: Schema.Struct({ uploads: Schema.String }),
        }),
      }),
    ),
  }),
)
const Playlist = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        snippet: Schema.Struct({
          title: Schema.String,
          description: Schema.String,
          publishedAt: Schema.DateTimeUtcFromString,
          videoOwnerChannelTitle: Schema.optionalKey(Schema.String),
        }),
        contentDetails: Schema.Struct({
          videoId: Schema.String,
          videoPublishedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
        }),
      }),
    ),
  }),
)

/** Official YouTube Data API v3 backend. Credentials belong to deployment configuration. */
export function youtubeAPI(options: { readonly apiKey: string; readonly revision?: string }) {
  if (options.apiKey.length === 0)
    throw new InvalidInput({ message: "YouTube API key is required" })
  const endpoint = (path: string, params: URLSearchParams) => {
    params.set("key", options.apiKey)
    return `https://www.googleapis.com/youtube/v3/${path}?${params}`
  }
  const channel = Effect.fn("youtubeAPI.channel")(function* (
    params: URLSearchParams,
    context: PluginContext,
  ) {
    params.set("part", "snippet,contentDetails")
    const response = yield* context.http.get(endpoint("channels", params))
    if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
    const result = yield* Schema.decodeEffect(Channels)(response.text).pipe(
      Effect.mapError(
        () => new UpstreamError({ message: "YouTube API returned invalid channel data" }),
      ),
    )
    if (!result.items[0]) return yield* new NotFound({ message: "YouTube channel not found" })
    return result.items[0]
  })
  const membership = Effect.fn("youtubeAPI.membership")(function* (
    playlistId: string,
    context: PluginContext,
  ) {
    const response = yield* context.http.get(
      endpoint(
        "playlistItems",
        new URLSearchParams({
          part: "snippet,contentDetails",
          playlistId,
          maxResults: "50",
          fields: "items(snippet/playlistId,contentDetails/videoId)",
        }),
      ),
    )
    // These generated playlists are not available for every channel.
    if (response.status === 404) return new Set<string>()
    if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
    const result = yield* Schema.decodeEffect(
      Schema.fromJsonString(
        Schema.Struct({
          items: Schema.Array(
            Schema.Struct({
              snippet: Schema.Struct({ playlistId: Schema.Literal(playlistId) }),
              contentDetails: Schema.Struct({ videoId: Schema.String }),
            }),
          ).check(Schema.isMaxLength(50)),
        }),
      ),
    )(response.text).pipe(
      Effect.mapError(
        () => new UpstreamError({ message: "YouTube API returned invalid classification data" }),
      ),
    )
    // Only positive membership is evidence; absence from this page is inconclusive.
    return new Set(result.items.map((item) => item.contentDetails.videoId))
  })
  return definePlugin({
    id: "youtube-api",
    version: `5:${options.revision ?? "1"}`,
    sources: [
      {
        id: "youtube",
        revision: "1",
        backends: [
          {
            id: "youtube-api",
            revision: "1",
            matches: matchesYouTube,
            resolve: Effect.fn("youtubeAPI.resolve")(function* (url, context) {
              const params = new URLSearchParams()
              const id = channelFromUrl(url)
              if (id !== undefined) {
                if (!channelPattern.test(id))
                  return yield* new InvalidInput({ message: "Invalid YouTube channel ID" })
                params.set("id", id)
              } else if (url.pathname.startsWith("/@"))
                params.set("forHandle", url.pathname.slice(1).split("/")[0]!)
              else if (url.pathname.startsWith("/user/"))
                params.set("forUsername", url.pathname.split("/")[2]!)
              else
                return yield* new UpstreamError({
                  message:
                    "YouTube API cannot resolve this legacy URL; use a channel URL or handle",
                })
              const result = yield* channel(params, context)
              return canonicalChannel(result.id, result.snippet.title)
            }),
            fetch: Effect.fn("youtubeAPI.fetch")(function* (source, state, context) {
              const resolved = yield* channel(
                new URLSearchParams({ id: source.upstreamKey }),
                context,
              )
              if (resolved.id !== source.upstreamKey)
                return yield* new UpstreamError({
                  message: "YouTube API returned a different channel",
                })
              const params = new URLSearchParams({
                part: "snippet,contentDetails",
                playlistId: resolved.contentDetails.relatedPlaylists.uploads,
                maxResults: "50",
              })
              // Playlist ETags do not cover changes to a video's duration or live status.
              const response = yield* context.http.get(endpoint("playlistItems", params))
              if (response.status !== 200) return yield* youtubeError(response, yield* context.now)
              const items: FetchedItem[] = []
              const result = yield* Schema.decodeEffect(Playlist)(response.text).pipe(
                Effect.mapError(
                  () => new UpstreamError({ message: "YouTube API returned invalid items" }),
                ),
              )
              if (result.items.length > 50)
                return yield* new UpstreamError({
                  message: "YouTube API returned too many playlist items",
                })
              const ids = [...new Set(result.items.map((entry) => entry.contentDetails.videoId))]
              const current = new Set(ids)
              // Recheck a bounded archive slice, oldest observation first, on every refresh.
              const archived = (state.items ?? [])
                .flatMap((item) => {
                  const videoId = item.upstreamKey.match(/^youtube:([a-zA-Z0-9_-]+)$/)?.[1]
                  return item.sourceId === source.id && videoId && !current.has(videoId)
                    ? [{ item, videoId }]
                    : []
                })
                .sort(
                  (a, b) =>
                    a.item.updatedAt - b.item.updatedAt || a.videoId.localeCompare(b.videoId),
                )
                .slice(0, 50)
              ids.push(...archived.map((entry) => entry.videoId))
              const batches = Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) =>
                ids.slice(index * 50, index * 50 + 50),
              )
              const responses = yield* Effect.forEach(
                batches,
                (batch) =>
                  Effect.gen(function* () {
                    const videos = yield* context.http.get(
                      endpoint(
                        "videos",
                        new URLSearchParams({
                          part: "snippet,contentDetails,liveStreamingDetails",
                          id: batch.join(","),
                        }),
                      ),
                    )
                    if (videos.status !== 200)
                      return yield* youtubeError(videos, yield* context.now)
                    return yield* parseVideoDetails(videos.text, batch)
                  }),
                { concurrency: 2 },
              )
              const details = new Map(responses.flatMap((response) => [...response]))
              const removed = ids.filter((id) => !details.has(id)).map((id) => `youtube:${id}`)
              const [shorts, videos] =
                details.size === 0
                  ? ([new Set<string>(), new Set<string>()] as const)
                  : yield* Effect.all(
                      [
                        membership(`UUSH${source.upstreamKey.slice(2)}`, context),
                        membership(`UULF${source.upstreamKey.slice(2)}`, context),
                      ],
                      { concurrency: 2 },
                    )
              const previousKinds = new Map<string, (typeof YouTubeMetadata.Type)["kind"]>()
              for (const item of state.items ?? []) {
                const metadata = Schema.decodeUnknownOption(YouTubeMetadata)(item.metadata.youtube)
                if (
                  item.sourceId === source.id &&
                  metadata._tag === "Some" &&
                  metadata.value.channelId === source.upstreamKey &&
                  item.upstreamKey === `youtube:${metadata.value.videoId}`
                )
                  previousKinds.set(metadata.value.videoId, metadata.value.kind)
              }
              const kindFor = (id: string) =>
                shorts.has(id)
                  ? "short"
                  : videos.has(id)
                    ? "video"
                    : (previousKinds.get(id) ?? "unknown")
              const observedAt = yield* context.now
              for (const entry of result.items) {
                const videoId = entry.contentDetails.videoId
                const video = details.get(videoId)
                if (!video) continue
                const publishedAt = DateTime.toEpochMillis(
                  entry.contentDetails.videoPublishedAt ?? entry.snippet.publishedAt,
                )
                items.push({
                  upstreamKey: `youtube:${videoId}`,
                  sourceId: source.id,
                  url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
                  title: entry.snippet.title,
                  description: entry.snippet.description,
                  author: entry.snippet.videoOwnerChannelTitle ?? resolved.snippet.title,
                  publishedAt,
                  // YouTube exposes no modification time for changing video metadata.
                  updatedAt: Math.max(publishedAt, observedAt),
                  duration: video.duration,
                  image: {
                    url: `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
                    width: 480,
                    height: 360,
                  },
                  metadata: {
                    youtube: {
                      videoId,
                      channelId: source.upstreamKey,
                      kind: kindFor(videoId),
                      liveStatus: video.liveStatus,
                    },
                  },
                })
              }
              for (const entry of archived) {
                const video = details.get(entry.videoId)
                if (!video) continue
                const { id: _id, ...item } = entry.item
                items.push({
                  ...item,
                  updatedAt: Math.max(item.updatedAt, observedAt),
                  duration: video.duration,
                  metadata: {
                    ...item.metadata,
                    youtube: {
                      videoId: entry.videoId,
                      channelId: source.upstreamKey,
                      kind: kindFor(entry.videoId),
                      liveStatus: video.liveStatus,
                    },
                  },
                })
              }
              return {
                items,
                removed,
                image:
                  resolved.snippet.thumbnails?.high ??
                  resolved.snippet.thumbnails?.medium ??
                  resolved.snippet.thumbnails?.default ??
                  null,
                freshFor: 15 * 60_000,
                etag: undefined,
                lastModified: undefined,
              }
            }),
          },
        ],
      },
    ],
  })
}
