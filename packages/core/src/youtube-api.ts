import { DateTime, Effect, Option, Schema } from "effect"
import { InvalidInput, NotFound, RateLimited, Unavailable, UpstreamError } from "./errors.ts"
import type { HttpReply } from "./http.ts"
import { definePlugin } from "./plugin-core.ts"
import type { PluginContext, Provider, Step } from "./plugin-core.ts"
import { JsonObject } from "./schema.ts"
import type { Item, StoredSource } from "./schema.ts"
import {
  allLists,
  channelPattern,
  channelUrl,
  isPlaylistRef,
  kinds,
  playlistId,
  playlistRef,
  playlistUrl,
  videoId,
  videoUrl,
  youtubeLinks,
} from "./youtube-shared.ts"
import type { YouTubeList } from "./youtube-shared.ts"

const Thumbnail = Schema.optionalKey(Schema.Struct({ url: Schema.String }))
const Thumbnails = Schema.optionalKey(
  Schema.Struct({
    default: Thumbnail,
    medium: Thumbnail,
    high: Thumbnail,
    standard: Thumbnail,
    maxres: Thumbnail,
  }),
)
const Channels = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        snippet: Schema.Struct({ title: Schema.String, thumbnails: Thumbnails }),
      }),
    ),
  ),
})
const PlaylistItems = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(Schema.Struct({ contentDetails: Schema.Struct({ videoId: Schema.String }) })),
  ),
})
const Video = Schema.Struct({
  id: Schema.String,
  snippet: Schema.Struct({
    title: Schema.String,
    description: Schema.optionalKey(Schema.String),
    channelId: Schema.String,
    channelTitle: Schema.String,
    publishedAt: Schema.DateTimeUtcFromString,
    thumbnails: Thumbnails,
    liveBroadcastContent: Schema.optionalKey(Schema.String),
    defaultAudioLanguage: Schema.optionalKey(Schema.String),
    defaultLanguage: Schema.optionalKey(Schema.String),
  }),
  contentDetails: Schema.optionalKey(
    Schema.Struct({ duration: Schema.optionalKey(Schema.String) }),
  ),
  liveStreamingDetails: Schema.optionalKey(
    Schema.Struct({
      actualEndTime: Schema.optionalKey(Schema.String),
      scheduledStartTime: Schema.optionalKey(Schema.DateTimeUtcFromString),
    }),
  ),
})
type Video = typeof Video.Type
const Videos = Schema.Struct({ items: Schema.optionalKey(Schema.Array(Video)) })
const Durations = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        contentDetails: Schema.optionalKey(
          Schema.Struct({ duration: Schema.optionalKey(Schema.String) }),
        ),
        liveStreamingDetails: Schema.optionalKey(
          Schema.Struct({
            actualStartTime: Schema.optionalKey(Schema.String),
            actualEndTime: Schema.optionalKey(Schema.String),
            scheduledStartTime: Schema.optionalKey(Schema.DateTimeUtcFromString),
          }),
        ),
      }),
    ),
  ),
})
type Lookup = NonNullable<typeof Durations.Type.items>[number]
const VideoMetadata = Schema.Struct({ youtube: Schema.Struct({ videoId: Schema.String }) })
const Playlists = Schema.Struct({
  items: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        snippet: Schema.Struct({ title: Schema.String, thumbnails: Thumbnails }),
      }),
    ),
  ),
})
const ApiError = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      errors: Schema.optionalKey(Schema.Array(Schema.Struct({ reason: Schema.String }))),
    }),
  }),
)

type Thumbnails = { readonly [size: string]: { readonly url: string } | undefined } | undefined

const image = (thumbnails: Thumbnails) => {
  const url =
    thumbnails?.maxres?.url ??
    thumbnails?.standard?.url ??
    thumbnails?.high?.url ??
    thumbnails?.medium?.url ??
    thumbnails?.default?.url
  return url?.startsWith("https://") ? url : null
}

/** ISO 8601 durations such as PT1H2M3S, in milliseconds. */
const duration = (value: string | undefined) => {
  const match =
    value === undefined ? null : /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value)
  if (!match) return null
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  const total = (((days ?? 0) * 24 + (hours ?? 0)) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0)
  return total > 0 ? total * 1000 : null
}

const statusOf = (video: Video) =>
  video.liveStreamingDetails?.actualEndTime
    ? "ended"
    : video.snippet.liveBroadcastContent === "live" ||
        video.snippet.liveBroadcastContent === "upcoming"
      ? video.snippet.liveBroadcastContent
      : "none"

const videoItem = (video: Video, kind: string): Item => {
  const status = statusOf(video)
  const language = video.snippet.defaultAudioLanguage ?? video.snippet.defaultLanguage
  // Upcoming premieres and streams start when they were scheduled, not when their page was made.
  const scheduled =
    status === "live" || status === "upcoming"
      ? video.liveStreamingDetails?.scheduledStartTime
      : undefined
  return {
    key: `youtube:${video.id}`,
    url: videoUrl(video.id, kind === "short" ? "shorts" : "videos"),
    title: video.snippet.title,
    description: video.snippet.description ?? "",
    author: video.snippet.channelTitle,
    publishedAt: DateTime.toEpochMillis(video.snippet.publishedAt),
    duration:
      status === "live" || status === "upcoming" ? null : duration(video.contentDetails?.duration),
    image: image(video.snippet.thumbnails) ?? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
    kind,
    metadata: {
      youtube: {
        videoId: video.id,
        liveStatus: status,
        ...(scheduled === undefined
          ? {}
          : { scheduledStartTime: DateTime.toEpochMillis(scheduled) }),
      },
    },
    ...(language === undefined ? {} : { language }),
  }
}

/** Playlists don't sit in a Shorts list, so Shorts are the videos of three minutes or less. */
const playlistKind = (video: Video) => {
  const status = statusOf(video)
  if (status !== "none") return "live"
  const length = duration(video.contentDetails?.duration)
  return length !== null && length <= 180_000 ? "short" : "video"
}

/** Kept videos past the latest page, which are rechecked so deleted ones leave the feed. */
const outside = (source: StoredSource, listed: ReadonlySet<string>) =>
  source.items
    .map((item) => item.key.replace(/^youtube:/, ""))
    .filter((id) => !listed.has(id))
    .slice(-50)

const chunks = <A>(values: readonly A[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  )

const reasons = (response: HttpReply) => {
  const parsed = Schema.decodeOption(ApiError)(response.text)
  return parsed._tag === "Some"
    ? (parsed.value.error.errors ?? []).map((error) => error.reason)
    : []
}

function failure(response: HttpReply, what: string) {
  const why = reasons(response)
  if (response.status === 429 || why.some((reason) => /quota|rateLimit/i.test(reason)))
    return new RateLimited({
      message: "The YouTube API key is out of quota",
      retryAfter: 3_600_000,
    })
  if (response.status === 400 || response.status === 401 || response.status === 403)
    return new Unavailable({ message: "YouTube rejected the API key or request" })
  if (response.status === 404) return new NotFound({ message: `${what} not found on YouTube` })
  return new UpstreamError({ message: `The YouTube API returned ${response.status}` })
}

const request = <A>(
  apiKey: string,
  path: string,
  schema: Schema.Decoder<A>,
  what: string,
  context: PluginContext,
) =>
  Effect.gen(function* () {
    const separator = path.includes("?") ? "&" : "?"
    const response = yield* context.http.get(
      `https://www.googleapis.com/youtube/v3/${path}${separator}key=${encodeURIComponent(apiKey)}`,
    )
    if (response.status !== 200) return yield* failure(response, what)
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(response.text).pipe(
      Effect.mapError(
        () => new UpstreamError({ message: "The YouTube API returned unexpected data" }),
      ),
    )
  })

export interface YouTubeAPIOptions {
  /** A YouTube Data API v3 key from Google Cloud. */
  readonly apiKey: string
  /** Which of a channel's lists to fetch. Each list is one quota unit per refresh. Default: all. */
  readonly lists?: readonly YouTubeList[]
}

/**
 * YouTube channels and playlists through the YouTube Data API: no captchas, 50 videos per list or
 * playlist, durations and livestream status. Finding a channel or playlist costs 1 quota unit; a
 * refresh costs 1 per list or playlist plus 1 or 2.
 */
export function youtubeAPI(options: YouTubeAPIOptions) {
  if (!options.apiKey) throw new InvalidInput({ message: "youtubeAPI() needs an API key" })
  const selected = options.lists ?? allLists

  const get = <A>(path: string, schema: Schema.Decoder<A>, what: string, context: PluginContext) =>
    request(options.apiKey, path, schema, what, context)

  const channel = Effect.fn("youtubeAPI.channel")(function* (
    query: string,
    context: PluginContext,
  ) {
    const result = yield* get(`channels?part=snippet&${query}`, Channels, "Channel", context)
    const found = result.items?.[0]
    if (!found || !channelPattern.test(found.id))
      return yield* new NotFound({ message: "Channel not found on YouTube" })
    return {
      key: found.id,
      url: channelUrl(found.id),
      name: found.snippet.title,
      image: image(found.snippet.thumbnails),
      links: [],
    }
  })

  const resolve = Effect.fn("youtubeAPI.resolve")(function* (url: URL, context: PluginContext) {
    const playlist = playlistRef(url)
    if (playlist !== undefined) {
      const result = yield* get(
        `playlists?part=snippet&id=${encodeURIComponent(playlist)}`,
        Playlists,
        "Playlist",
        context,
      )
      const found = result.items?.[0]
      if (!found) return yield* new NotFound({ message: "Playlist not found on YouTube" })
      return {
        key: found.id,
        url: playlistUrl(found.id),
        name: found.snippet.title,
        image: image(found.snippet.thumbnails),
        links: [],
      }
    }
    const video = videoId(url)
    if (video !== undefined) {
      const result = yield* get(
        `videos?part=snippet&id=${encodeURIComponent(video)}`,
        Videos,
        "Video",
        context,
      )
      const owner = result.items?.[0]?.snippet.channelId
      if (owner === undefined) return yield* new NotFound({ message: "Video not found on YouTube" })
      return yield* channel(`id=${owner}`, context)
    }
    const ref = youtubeLinks.ref(url)
    if (ref !== undefined && (channelPattern.test(ref) || isPlaylistRef(ref)))
      return yield* channel(`id=${ref}`, context)
    if (ref !== undefined)
      return yield* channel(`forHandle=${encodeURIComponent(`@${ref.replace(/^@/, "")}`)}`, context)
    const user = /^\/user\/([^/]+)/.exec(url.pathname)?.[1]
    if (user !== undefined)
      return yield* channel(`forUsername=${encodeURIComponent(user)}`, context)
    // Custom /c/ links have no API lookup; youtubeRSS() can read them in a fallback().
    return yield* new Unavailable({ message: "The YouTube API can't look up this kind of link" })
  })

  const channelList = Effect.fn("youtubeAPI.channelList")(function* (
    channelId: string,
    list: YouTubeList,
    context: PluginContext,
  ) {
    const result = yield* get(
      `playlistItems?part=contentDetails&maxResults=50&playlistId=${playlistId(channelId, list)}`,
      PlaylistItems,
      "Playlist",
      context,
    ).pipe(
      // A channel that never posted to a list has no playlist for it.
      Effect.catchTag("NotFound", () => Effect.succeed({ items: [] })),
    )
    return (result.items ?? []).map((entry) => ({ id: entry.contentDetails.videoId, list }))
  })

  const details = Effect.fn("youtubeAPI.details")(function* (
    ids: readonly string[],
    context: PluginContext,
  ) {
    const pages = yield* Effect.forEach(chunks(ids, 50), (batch) =>
      get(
        `videos?part=snippet,contentDetails,liveStreamingDetails&id=${batch.join(",")}`,
        Videos,
        "Video",
        context,
      ),
    )
    return new Map(pages.flatMap((page) => page.items ?? []).map((video) => [video.id, video]))
  })

  const playlistVideos = Effect.fn("youtubeAPI.playlistVideos")(function* (
    id: string,
    context: PluginContext,
  ) {
    const result = yield* get(
      `playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(id)}`,
      PlaylistItems,
      "Playlist",
      context,
    )
    return (result.items ?? []).map((entry) => entry.contentDetails.videoId)
  })

  const fetchPlaylist = Effect.fn("youtubeAPI.fetchPlaylist")(function* (
    source: StoredSource,
    context: PluginContext,
  ) {
    const listed = yield* playlistVideos(source.key, context)
    const ids = [...listed, ...outside(source, new Set(listed))]
    const found = yield* details(ids, context)
    const items = ids.flatMap((id): Item[] => {
      const video = found.get(id)
      return video ? [videoItem(video, playlistKind(video))] : []
    })
    const removed = ids.filter((id) => !found.has(id)).map((id) => `youtube:${id}`)
    return { items, removed }
  })

  const provider: Provider = {
    ...youtubeLinks,
    resolve,
    fetch: Effect.fn("youtubeAPI.fetch")(function* (source, context) {
      if (isPlaylistRef(source.key)) return yield* fetchPlaylist(source, context)
      const pages = yield* Effect.forEach(
        selected,
        (list) => channelList(source.key, list, context),
        { concurrency: "unbounded" },
      )
      // Shorts and livestreams also show up in uploads; the more specific list wins.
      const listed = new Map<string, YouTubeList>()
      for (const entry of pages.flat())
        if (!listed.has(entry.id) || entry.list !== "videos") listed.set(entry.id, entry.list)
      const ids = [...listed.keys(), ...outside(source, new Set(listed.keys()))]
      const found = yield* details(ids, context)
      const previous = new Map(source.items.map((item) => [item.key, item]))
      const items = ids.flatMap((id): Item[] => {
        const video = found.get(id)
        if (!video) return []
        const list = listed.get(id)
        const kind = list ? kinds[list] : (previous.get(`youtube:${id}`)?.kind ?? "video")
        return [videoItem(video, kind)]
      })
      const removed = ids.filter((id) => !found.has(id)).map((id) => `youtube:${id}`)
      return items[0] ? { items, removed, name: items[0].author } : { items, removed }
    }),
  }
  return definePlugin({ id: "youtube-api", providers: [provider] })
}

export interface DurationsOptions {
  /** A YouTube Data API v3 key from Google Cloud. */
  readonly apiKey: string
}

const videoOf = (item: Item) => {
  const parsed = Schema.decodeUnknownOption(VideoMetadata)(item.metadata)
  return parsed._tag === "Some" ? parsed.value.youtube.videoId : undefined
}

/** A premiere or stream that hasn't started or hasn't ended, from its live streaming details. */
const pending = (video: Lookup) => {
  const live = video.liveStreamingDetails
  if (live === undefined || live.actualEndTime !== undefined) return undefined
  if (live.actualStartTime !== undefined) return { liveStatus: "live" }
  if (live.scheduledStartTime === undefined) return undefined
  return {
    liveStatus: "upcoming",
    scheduledStartTime: DateTime.toEpochMillis(live.scheduledStartTime),
  }
}

/** An item with its `metadata.youtube` extended, keeping what the provider put there. */
const withYouTube = (item: Item, fields: Readonly<Record<string, string | number>>): Item => {
  const current = Option.getOrElse(
    Schema.decodeUnknownOption(JsonObject)(item.metadata.youtube),
    (): JsonObject => ({}),
  )
  return { ...item, metadata: { ...item.metadata, youtube: { ...current, ...fields } } }
}

/**
 * Fills in the duration of YouTube videos that have none, such as from `youtubeRSS()`, so
 * `?min=` and `?max=` work on them. One quota unit per 50 new videos: durations are saved, and
 * videos YouTube gives none for yet, or a failed lookup, are tried again on the next refresh.
 * Premieres and streams that haven't ended get `metadata.youtube.liveStatus` (`upcoming` or
 * `live`) and their scheduled start from the same call, for `hideUpcoming()` and calendars, until
 * they have a duration.
 */
export function durations(options: DurationsOptions) {
  if (!options.apiKey) throw new InvalidInput({ message: "durations() needs an API key" })
  const lookup = (ids: readonly string[], context: PluginContext) =>
    Effect.forEach(chunks(ids, 50), (batch) =>
      request(
        options.apiKey,
        `videos?part=contentDetails,liveStreamingDetails&id=${batch.join(",")}`,
        Durations,
        "Video",
        context,
      ).pipe(
        Effect.map((page) => page.items ?? []),
        // Out of quota or unreachable, these durations stay unknown until the next refresh.
        Effect.orElseSucceed(() => []),
      ),
    ).pipe(Effect.map((pages) => new Map(pages.flat().map((video) => [video.id, video]))))
  const applyAll: NonNullable<Step["applyAll"]> = (items, _source, context) =>
    Effect.gen(function* () {
      const ids = [
        ...new Set(
          items.flatMap((item) => {
            const id = item.duration === null ? videoOf(item) : undefined
            return id === undefined ? [] : [id]
          }),
        ),
      ]
      const found = ids.length === 0 ? new Map<string, Lookup>() : yield* lookup(ids, context)
      return items.map((item) => {
        const id = videoOf(item)
        const video = id === undefined || item.duration !== null ? undefined : found.get(id)
        if (video === undefined) return undefined
        // A premiere or stream that hasn't ended has no duration yet, whatever YouTube says.
        const status = pending(video)
        if (status !== undefined) return withYouTube(item, status)
        // Items that have a duration, or that YouTube gave none for, aren't saved.
        const length = duration(video.contentDetails?.duration)
        return length === null ? undefined : { ...item, duration: length }
      })
    })
  const step: Step = {
    id: "durations",
    version: "1",
    // An upcoming or live video's status applies now, and it's looked up again next refresh.
    save: (result) => result === null || result.duration !== null,
    appliesTo: (source) => source.provider === "youtube",
    apply: (item, source, context) =>
      applyAll([item], source, context).pipe(Effect.map((results) => results[0] ?? item)),
    applyAll,
    merge: (item, saved) => (item.duration === null ? { ...item, duration: saved.duration } : item),
  }
  return definePlugin({ id: "youtube-durations", steps: [step] })
}
