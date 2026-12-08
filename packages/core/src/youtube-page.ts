import { Effect, Option, Schema } from "effect"
import { NotFound, UpstreamError } from "./errors.ts"
import { definePlugin } from "./plugin-core.ts"
import type { PluginContext, Provider } from "./plugin-core.ts"
import { JsonObject } from "./schema.ts"
import type { Item, StoredSource } from "./schema.ts"
import {
  allLists,
  channelUrl,
  failure,
  isPlaylistRef,
  kinds,
  liveStatus,
  pageHeaders,
  playlistUrl,
  refusal,
  resolveFromPages,
  videoItem,
  youtubeLinks,
} from "./youtube-shared.ts"
import type { YouTubeList } from "./youtube-shared.ts"

/** The channel tab each list is on. */
const tabs = { videos: "videos", shorts: "shorts", live: "streams" } as const
/** New videos looked up per refresh, one request each, from as far down each list as a public feed goes. */
const lookupsPerRefresh = 15
// The page normally names the client version; this one is old enough to be accepted.
const fallbackClientVersion = "2.20240101.00.00"

const initialData = /var ytInitialData = (\{.*?\});<\/script>/s

const Tab = Schema.Struct({
  tabRenderer: Schema.optionalKey(
    Schema.Struct({
      selected: Schema.optionalKey(Schema.Boolean),
      endpoint: Schema.optionalKey(
        Schema.Struct({
          commandMetadata: Schema.Struct({
            webCommandMetadata: Schema.Struct({ url: Schema.optionalKey(Schema.String) }),
          }),
        }),
      ),
      content: Schema.optionalKey(Schema.Unknown),
    }),
  ),
})
const Page = Schema.fromJsonString(
  Schema.Struct({
    contents: Schema.optionalKey(
      Schema.Struct({
        twoColumnBrowseResultsRenderer: Schema.Struct({ tabs: Schema.Array(Tab) }),
      }),
    ),
    alerts: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          alertRenderer: Schema.optionalKey(Schema.Struct({ type: Schema.String })),
        }),
      ),
    ),
    metadata: Schema.optionalKey(
      Schema.Struct({
        channelMetadataRenderer: Schema.optionalKey(Schema.Struct({ title: Schema.String })),
        playlistMetadataRenderer: Schema.optionalKey(Schema.Struct({ title: Schema.String })),
      }),
    ),
  }),
)
type Page = typeof Page.Type
const Lockup = Schema.Struct({
  contentId: Schema.String,
  contentType: Schema.Literal("LOCKUP_CONTENT_TYPE_VIDEO"),
  contentImage: Schema.optionalKey(Schema.Unknown),
  metadata: Schema.optionalKey(Schema.Unknown),
})
const ThumbnailBadge = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  badgeStyle: Schema.optionalKey(Schema.String),
})
const Badge = Schema.Struct({ badgeStyle: Schema.String })
const ReelWatch = Schema.Struct({ videoId: Schema.String })
const Player = Schema.fromJsonString(
  Schema.Struct({
    videoDetails: Schema.optionalKey(
      Schema.Struct({
        videoId: Schema.String,
        title: Schema.String,
        channelId: Schema.String,
        author: Schema.String,
        shortDescription: Schema.optionalKey(Schema.String),
        isUpcoming: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    microformat: Schema.optionalKey(
      Schema.Struct({
        playerMicroformatRenderer: Schema.Struct({
          publishDate: Schema.String,
          lengthSeconds: Schema.optionalKey(Schema.String),
          isShortsEligible: Schema.optionalKey(Schema.Boolean),
          liveBroadcastDetails: Schema.optionalKey(
            Schema.Struct({
              isLiveNow: Schema.optionalKey(Schema.Boolean),
              startTimestamp: Schema.optionalKey(Schema.String),
              endTimestamp: Schema.optionalKey(Schema.String),
            }),
          ),
        }),
      }),
    ),
  }),
)

const PlayerRequest = Schema.fromJsonString(
  Schema.Struct({
    context: Schema.Struct({
      client: Schema.Struct({
        clientName: Schema.String,
        clientVersion: Schema.String,
        hl: Schema.String,
      }),
    }),
    videoId: Schema.String,
  }),
)
const encodePlayerRequest = Schema.encodeSync(PlayerRequest)

/** A video on a list, with what its thumbnail says. */
interface Listed {
  readonly id: string
  /** The length on its thumbnail, which upcoming and live videos don't have yet. */
  readonly duration: number | null
  readonly live: boolean
}

/** Every value under `key` in a page's data, in page order. */
function under(node: unknown, key: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const child of node) under(child, key, found)
    return found
  }
  if (node === null || typeof node !== "object") return found
  for (const [name, value] of Object.entries(node)) {
    if (name === key) found.push(value)
    else under(value, key, found)
  }
  return found
}

const decodeAll = <A>(schema: Schema.Decoder<A>, nodes: readonly unknown[]) =>
  nodes.flatMap((node) => Option.toArray(Schema.decodeUnknownOption(schema)(node)))

/** Thumbnail lengths such as 13:39 or 1:02:03, in milliseconds. */
const length = (text: string | undefined) => {
  const match = text === undefined ? null : /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text)
  if (!match) return null
  const [hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  return (((hours ?? 0) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0)) * 1000
}

function listed(content: unknown): Listed[] {
  const videos = decodeAll(Lockup, under(content, "lockupViewModel")).flatMap(
    (lockup): Listed[] => {
      // Members-only videos are left out of the public feeds and the Data API's lists.
      const badges = decodeAll(Badge, under(lockup.metadata, "badgeViewModel"))
      if (badges.some((badge) => badge.badgeStyle === "BADGE_MEMBERS_ONLY")) return []
      const thumbnail = decodeAll(
        ThumbnailBadge,
        under(lockup.contentImage, "thumbnailBadgeViewModel"),
      )
      const live = thumbnail.some(
        (badge) => badge.badgeStyle === "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE",
      )
      const duration = live
        ? null
        : (thumbnail.map((badge) => length(badge.text)).find((value) => value !== null) ?? null)
      return [{ id: lockup.contentId, duration, live }]
    },
  )
  // Shorts lists name each Short only in the link that opens it, and show no length.
  const shorts = under(content, "shortsLockupViewModel").flatMap((lockup): Listed[] => {
    const reel = decodeAll(ReelWatch, under(lockup, "reelWatchEndpoint"))[0]
    return reel === undefined ? [] : [{ id: reel.videoId, duration: null, live: false }]
  })
  return [...videos, ...shorts]
}

/**
 * The videos on the page's selected tab. A channel without the list asked for, such as one that
 * never streamed, gets another tab instead, so `path` checks it's the one asked for.
 */
function selectedTab(page: Page, path?: string) {
  const tab = page.contents?.twoColumnBrowseResultsRenderer.tabs.find(
    (entry) => entry.tabRenderer?.selected === true,
  )?.tabRenderer
  if (tab === undefined) return []
  const url = tab.endpoint?.commandMetadata.webCommandMetadata.url
  if (path !== undefined && !url?.endsWith(`/${path}`)) return []
  return listed(tab.content)
}

/**
 * The newest videos on a list that the feed doesn't have yet, as many as a public feed holds.
 * Older videos past that window aren't added after the fact, and a video that couldn't be looked
 * up is tried again until newer ones push it out.
 */
function unknown<A extends Listed>(entries: readonly A[], known: ReadonlyMap<string, Item>) {
  return entries.slice(0, lookupsPerRefresh).filter((entry) => !known.has(`youtube:${entry.id}`))
}

/** Lists side by side, newest first: the first of each, then the second of each and so on. */
function interleave<A>(lists: readonly (readonly A[])[]) {
  const longest = Math.max(0, ...lists.map((list) => list.length))
  return Array.from({ length: longest }, (_, index) =>
    lists.flatMap((list) => list.slice(index, index + 1)),
  ).flat()
}

/** Down to the second, with an offset, such as YouTube's 2026-11-21T18:02:12-08:00. */
const instant = (value: string | undefined) => {
  if (value === undefined || !/T\d{2}:\d{2}:\d{2}/.test(value)) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

/** A known item with its metadata.youtube.liveStatus changed, as the Data API would say it. */
function withStatus(item: Item, status: "live" | "ended"): Item {
  const current = Option.getOrElse(
    Schema.decodeUnknownOption(JsonObject)(item.metadata.youtube),
    (): JsonObject => ({}),
  )
  // A finished stream has no schedule left.
  const kept =
    status === "ended"
      ? Object.fromEntries(
          Object.entries(current).filter(([name]) => name !== "scheduledStartTime"),
        )
      : current
  return { ...item, metadata: { ...item.metadata, youtube: { ...kept, liveStatus: status } } }
}

/**
 * A known item with what its list shows now: a length it didn't have, and a stream that started
 * or ended. Undefined when nothing changed, so everything else another backend said stays.
 */
function update(item: Item, entry: Listed): Item | undefined {
  const status = liveStatus(item)
  if (entry.live)
    return status === undefined || status === "upcoming" ? withStatus(item, "live") : undefined
  if (entry.duration === null) return undefined
  const ended = status === "upcoming" || status === "live"
  if (!ended && item.duration !== null) return undefined
  return {
    ...(ended ? withStatus(item, "ended") : item),
    duration: item.duration ?? entry.duration,
  }
}

const readPage = Effect.fn("youtubePage.readPage")(function* (
  url: string,
  what: "Channel" | "Playlist",
  context: PluginContext,
) {
  const response = yield* context.http.get(url, pageHeaders)
  const refused = refusal(response)
  if (refused !== undefined) return yield* refused
  if (response.status !== 200) return yield* failure(response, yield* context.now, what)
  const changed = new UpstreamError({ message: "YouTube's page changed" })
  const json = initialData.exec(response.text)?.[1]
  if (json === undefined) return yield* changed
  const page = yield* Schema.decodeEffect(Page)(json).pipe(Effect.mapError(() => changed))
  if (page.contents === undefined) {
    // YouTube says a channel or playlist doesn't exist with a 200 and an alert.
    if (page.alerts?.some((alert) => alert.alertRenderer?.type === "ERROR"))
      return yield* new NotFound({ message: `${what} not found on YouTube` })
    return yield* changed
  }
  const client = /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(response.text)?.[1]
  return { page, client: client ?? fallbackClientVersion }
})

/** A video's details and its exact publication time, from the player endpoint its page uses. */
const lookup = Effect.fn("youtubePage.lookup")(function* (
  id: string,
  client: string,
  context: PluginContext,
) {
  const response = yield* context.http.post(
    "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
    encodePlayerRequest({
      context: { client: { clientName: "WEB", clientVersion: client, hl: "en" } },
      videoId: id,
    }),
    { ...pageHeaders, "content-type": "application/json" },
  )
  const refused = refusal(response)
  if (refused !== undefined) return yield* refused
  // The endpoint answers 404 to clients it doesn't know, not for missing videos.
  if (response.status === 404)
    return yield* new UpstreamError({ message: "YouTube's player refused the request" })
  if (response.status !== 200) return yield* failure(response, yield* context.now, "Video")
  const undated = new UpstreamError({ message: `YouTube gave no date for video ${id}` })
  const player = yield* Schema.decodeEffect(Player)(response.text).pipe(
    Effect.mapError(() => undated),
  )
  const details = player.videoDetails
  const format = player.microformat?.playerMicroformatRenderer
  const publishedAt = instant(format?.publishDate)
  if (details === undefined || format === undefined || publishedAt === undefined)
    return yield* undated
  return { details, format, publishedAt }
})

type Lookup = Effect.Success<ReturnType<typeof lookup>>

/** A list's kind for a channel's videos; a playlist's videos say their own. */
function playerItem({ details, format, publishedAt }: Lookup, kind: string | undefined): Item {
  const live = format.liveBroadcastDetails
  const status =
    details.isUpcoming === true
      ? "upcoming"
      : live?.isLiveNow === true
        ? "live"
        : live?.endTimestamp !== undefined
          ? "ended"
          : "none"
  const pending = status === "upcoming" || status === "live"
  // Upcoming premieres and streams start when they were scheduled, not when their page was made.
  const start = pending ? instant(live?.startTimestamp) : undefined
  const seconds = Number(format.lengthSeconds ?? 0)
  return videoItem({
    id: details.videoId,
    title: details.title,
    description: details.shortDescription ?? "",
    author: details.author,
    publishedAt,
    duration: pending || !(seconds > 0) ? null : seconds * 1000,
    image: null,
    kind:
      kind ?? (status !== "none" ? "live" : format.isShortsEligible === true ? "short" : "video"),
    liveStatus: status,
    ...(start === undefined ? {} : { scheduledStartTime: start }),
  })
}

export interface YouTubePageOptions {
  /** Which of a channel's lists to fetch. Each list is one request per refresh. Default: all. */
  readonly lists?: readonly YouTubeList[]
}

/**
 * YouTube channels and playlists through their own pages, with no key, with durations and live
 * status. Lists show no dates, so each new video is looked up once, up to 15 per refresh, and
 * videos a feed already has keep what another backend said about them. YouTube may answer servers
 * with a consent page or a captcha, and its pages aren't an official API and can change, so it
 * suits a fallback.
 */
export function youtubePage(options: YouTubePageOptions = {}) {
  const selected = options.lists ?? allLists

  /** New videos looked up, newest first, and known ones updated from what their list shows. */
  const collect = Effect.fn("youtubePage.collect")(function* (
    source: StoredSource,
    lists: readonly (readonly (Listed & { readonly kind?: string })[])[],
    client: string,
    context: PluginContext,
  ) {
    const known = new Map(source.items.map((item) => [item.key, item]))
    const updated = lists.flat().flatMap((entry) => {
      const item = known.get(`youtube:${entry.id}`)
      const next = item === undefined ? undefined : update(item, entry)
      return next === undefined ? [] : [next]
    })
    const fresh = [
      ...new Map(
        interleave(lists.map((list) => unknown(list, known))).map((entry) => [entry.id, entry]),
      ).values(),
    ].slice(0, lookupsPerRefresh)
    const results = yield* Effect.forEach(
      fresh,
      (entry) =>
        lookup(entry.id, client, context).pipe(
          Effect.map((found) =>
            // A channel's list only holds its own videos, as its feed would.
            entry.kind !== undefined && found.details.channelId !== source.key
              ? undefined
              : playerItem(found, entry.kind),
          ),
          Effect.result,
        ),
      { concurrency: 4 },
    )
    const failed = results.flatMap((result) => (result._tag === "Failure" ? [result.failure] : []))
    // A video that can't be looked up waits for the next refresh, unless none could be.
    const first = failed[0]
    if (first !== undefined && failed.length === results.length) return yield* first
    const found = results.flatMap((result) =>
      result._tag === "Success" && result.success !== undefined ? [result.success] : [],
    )
    return [...found, ...updated]
  })

  const fetchChannel = Effect.fn("youtubePage.fetchChannel")(function* (
    source: StoredSource,
    context: PluginContext,
  ) {
    const pages = yield* Effect.forEach(
      selected,
      (list) =>
        readPage(`${channelUrl(source.key)}/${tabs[list]}`, "Channel", context).pipe(
          Effect.map((read) => ({ ...read, list })),
        ),
      { concurrency: "unbounded" },
    )
    const lists = pages.map(({ page, list }) =>
      selectedTab(page, tabs[list]).map((entry) => ({ ...entry, kind: kinds[list] })),
    )
    const items = yield* collect(source, lists, pages[0]?.client ?? fallbackClientVersion, context)
    const name = pages[0]?.page.metadata?.channelMetadataRenderer?.title
    return name === undefined ? { items } : { items, name }
  })

  const fetchPlaylist = Effect.fn("youtubePage.fetchPlaylist")(function* (
    source: StoredSource,
    context: PluginContext,
  ) {
    const { page, client } = yield* readPage(playlistUrl(source.key), "Playlist", context)
    const items = yield* collect(source, [selectedTab(page)], client, context)
    const name = page.metadata?.playlistMetadataRenderer?.title
    return name === undefined ? { items } : { items, name }
  })

  const provider: Provider = {
    ...youtubeLinks,
    resolve: resolveFromPages(),
    fetch: (source, context) =>
      isPlaylistRef(source.key) ? fetchPlaylist(source, context) : fetchChannel(source, context),
  }
  return definePlugin({ id: "youtube-page", providers: [provider] })
}
