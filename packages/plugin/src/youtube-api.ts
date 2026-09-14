import { DateTime, Effect, Schema } from "effect"
import { definePlugin, InvalidInput, NotFound, UpstreamError } from "@feedbrew/core"
import type { FetchedItem, PluginContext } from "@feedbrew/core"
import {
  canonicalChannel,
  channelFromUrl,
  channelPattern,
  matchesYouTube,
  youtubeError,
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
  return definePlugin({
    id: "youtube-api",
    version: `2:${options.revision ?? "1"}`,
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
              const headers: Record<string, string> = {}
              if (state.etag !== undefined) headers["if-none-match"] = state.etag
              const response = yield* context.http.get(endpoint("playlistItems", params), headers)
              if (response.status !== 200 && response.status !== 304)
                return yield* youtubeError(response, yield* context.now)
              const items: FetchedItem[] = []
              if (response.status === 200) {
                const result = yield* Schema.decodeEffect(Playlist)(response.text).pipe(
                  Effect.mapError(
                    () => new UpstreamError({ message: "YouTube API returned invalid items" }),
                  ),
                )
                for (const entry of result.items) {
                  const videoId = entry.contentDetails.videoId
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
                    updatedAt: publishedAt,
                    image: {
                      url: `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
                      width: 480,
                      height: 360,
                    },
                    metadata: {
                      youtube: { videoId, channelId: source.upstreamKey, kind: "unknown" },
                    },
                  })
                }
              }
              return {
                items: response.status === 304 ? null : items,
                image:
                  resolved.snippet.thumbnails?.high ??
                  resolved.snippet.thumbnails?.medium ??
                  resolved.snippet.thumbnails?.default ??
                  null,
                freshFor: 15 * 60_000,
                etag: response.headers.etag,
                lastModified: undefined,
              }
            }),
          },
        ],
      },
    ],
  })
}
