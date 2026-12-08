import { DateTime, Effect, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { UpstreamError } from "./errors.ts"
import { definePlugin, keepIf } from "./plugin-core.ts"
import type { PluginContext, Provider } from "./plugin-core.ts"
import type { Item, StoredSource } from "./schema.ts"
import {
  allLists,
  channelUrl,
  failure,
  isPlaylistRef,
  kinds,
  liveStatus,
  playlistFeedUrl,
  playlistId,
  playlistUrl,
  resolveFromPages,
  videoItem,
  youtubeLinks,
} from "./youtube-shared.ts"
import type { YouTubeList } from "./youtube-shared.ts"

export {
  durations,
  youtubeAPI,
  type DurationsOptions,
  type YouTubeAPIOptions,
} from "./youtube-api.ts"
export { youtubePage, type YouTubePageOptions } from "./youtube-page.ts"
export { transcripts, type TranscriptsOptions } from "./youtube-transcripts.ts"
export type { YouTubeList } from "./youtube-shared.ts"

const Entry = Schema.Struct({
  videoId: Schema.String,
  title: Schema.String,
  published: Schema.DateTimeUtcFromString,
  author: Schema.Struct({ name: Schema.String }),
  link: Schema.optionalKey(
    Schema.Array(Schema.Struct({ href: Schema.String, rel: Schema.optionalKey(Schema.String) })),
  ),
  group: Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    thumbnail: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
  }),
})
type Entry = typeof Entry.Type

const Atom = Schema.Struct({
  feed: Schema.Struct({
    title: Schema.optionalKey(Schema.String),
    entry: Schema.optionalKey(Schema.Array(Entry)),
  }),
})

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (_name, path) => path === "feed.entry" || path === "feed.entry.link",
})

const parseFeed = Effect.fn("youtubeRSS.parseFeed")(function* (text: string) {
  if (XMLValidator.validate(text) !== true)
    return yield* new UpstreamError({ message: "YouTube returned an invalid feed" })
  return yield* Schema.decodeUnknownEffect(Atom)(parser.parse(text)).pipe(
    Effect.mapError(() => new UpstreamError({ message: "YouTube returned an unexpected feed" })),
  )
})

/** A playlist's items have no list to say what they are, but their links do. */
const playlistKind = (url: string | undefined) => {
  if (url?.includes("/shorts/")) return "short"
  if (url?.includes("/live/")) return "live"
  return "video"
}

const toItem = (entry: Entry, list?: YouTubeList): Item => {
  const url = entry.link?.find((link) => link.rel !== "self")?.href
  return videoItem({
    id: entry.videoId,
    title: entry.title,
    description: entry.group.description ?? "",
    author: entry.author.name,
    publishedAt: DateTime.toEpochMillis(entry.published),
    duration: null,
    image: entry.group.thumbnail?.url ?? null,
    kind: list === undefined ? playlistKind(url) : kinds[list],
    ...(list === undefined && url !== undefined ? { url } : {}),
  })
}

const fromFeed = Effect.fn("youtubeRSS.fromFeed")(function* (id: string, context: PluginContext) {
  const response = yield* context.http.get(
    `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`,
  )
  // The page refused to answer, so a missing feed doesn't prove the channel is: another backend
  // may know.
  if (response.status === 404)
    return yield* new UpstreamError({ message: "YouTube refused the channel's page and feed" })
  if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
  const feed = yield* parseFeed(response.text)
  const name = feed.feed.title ?? feed.feed.entry?.[0]?.author.name ?? id
  return { key: id, url: channelUrl(id), name, image: null, links: [] }
})

const fromPlaylistFeed = Effect.fn("youtubeRSS.fromPlaylistFeed")(function* (
  id: string,
  pageAnswered: boolean,
  context: PluginContext,
) {
  const response = yield* context.http.get(playlistFeedUrl(id))
  if (response.status === 404 && !pageAnswered)
    return yield* new UpstreamError({ message: "YouTube refused the playlist's page and feed" })
  if (response.status !== 200) return yield* failure(response, yield* context.now, "Playlist")
  const feed = yield* parseFeed(response.text)
  return { key: id, url: playlistUrl(id), name: feed.feed.title ?? id, image: null, links: [] }
})

const resolve = resolveFromPages({ channel: fromFeed, playlist: fromPlaylistFeed })

/**
 * YouTube's feeds sometimes answer 404 for channels and playlists that exist. That fails upstream,
 * so a fallback can ask another backend.
 */
const missingFeeds = new UpstreamError({ message: "YouTube has no feed for this source" })

export interface YouTubeRSSOptions {
  /** Which of a channel's lists to fetch. Each list is one request per refresh. Default: all. */
  readonly lists?: readonly YouTubeList[]
}

/** YouTube channels and playlists through their public feeds: no API key, 15 videos per feed. */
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
    if (response.status === 404) return undefined
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
    const feed = yield* parseFeed(response.text)
    return (feed.feed.entry ?? []).map((entry) => toItem(entry, list))
  })
  const fetchPlaylist = Effect.fn("youtubeRSS.fetchPlaylist")(function* (
    source: StoredSource,
    context: PluginContext,
  ) {
    const response = yield* context.http.get(playlistFeedUrl(source.key))
    // The playlist was found, so a missing feed is YouTube's feeds failing.
    if (response.status === 404) return yield* missingFeeds
    if (response.status !== 200) return yield* failure(response, yield* context.now, "Playlist")
    const feed = yield* parseFeed(response.text)
    const items = (feed.feed.entry ?? []).map((entry) => toItem(entry))
    return { items, name: feed.feed.title ?? source.key }
  })
  const fetchChannel = Effect.fn("youtubeRSS.fetchChannel")(function* (
    source: StoredSource,
    context: PluginContext,
  ) {
    const results = yield* Effect.forEach(
      selected,
      (list) => fetchList(source.key, list, context),
      { concurrency: "unbounded" },
    )
    if (results.every((result) => result === undefined)) {
      // The channel's own feed tells lists it never posted to from feeds that are failing.
      const response = yield* context.http.get(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${source.key}`,
      )
      if (response.status === 404) return yield* missingFeeds
      if (response.status !== 200) return yield* failure(response, yield* context.now, "Channel")
    }
    const items = results.flatMap((result) => result ?? [])
    // The channel's name follows what its latest video says.
    return items[0] ? { items, name: items[0].author } : { items }
  })
  const provider: Provider = {
    ...youtubeLinks,
    resolve,
    fetch: (source, context) =>
      isPlaylistRef(source.key) ? fetchPlaylist(source, context) : fetchChannel(source, context),
  }
  return definePlugin({ id: "youtube-rss", providers: [provider] })
}

export interface HideShortsOptions {
  /** What to do with YouTube items not known to be a video, Short or livestream. Default: keep. */
  readonly unknown?: "keep" | "drop"
}

/** Hides YouTube Shorts. Items from other providers pass through. */
export const hideShorts = (options: HideShortsOptions = {}) =>
  keepIf(
    "hide-shorts",
    (item, source) =>
      source.provider !== "youtube" ||
      (item.kind !== "short" &&
        (options.unknown !== "drop" || item.kind === "video" || item.kind === "live")),
  )

export interface HideLiveStreamsOptions {
  /** Recordings of finished livestreams. Upcoming and live ones are always hidden. Default: hide. */
  readonly replays?: "hide" | "keep"
}

/**
 * Hides YouTube premieres and streams that haven't started, until they do. They're known from the
 * Data API, through `dataAPI()` or `durations()` installed before it.
 */
export const hideUpcoming = () =>
  keepIf(
    "hide-upcoming",
    (item, source) => source.provider !== "youtube" || liveStatus(item) !== "upcoming",
  )

/** Hides upcoming and live YouTube streams, and finished ones unless `replays: "keep"`. */
export const hideLiveStreams = (options: HideLiveStreamsOptions = {}) =>
  keepIf("hide-live-streams", (item, source) => {
    if (source.provider !== "youtube") return true
    const status = liveStatus(item)
    if (status === "upcoming" || status === "live") return false
    const replay = status === "ended" || (item.kind === "live" && status === undefined)
    return !replay || options.replays === "keep"
  })
