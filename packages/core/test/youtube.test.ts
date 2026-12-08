import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { ical, json, rss } from "../src/formats.ts"
import { spotifyAPI } from "../src/spotify.ts"
import { memoryStore } from "../src/store-core.ts"
import { fallback } from "../src/utils.ts"
import {
  durations,
  hideLiveStreams,
  hideShorts,
  hideUpcoming,
  youtubeAPI,
  youtubeRSS,
} from "../src/youtube.ts"
import { YouTube } from "../src/index.ts"
import * as Effectful from "../src/effect/index.ts"
import {
  channelId,
  channelPage,
  fakeHttp,
  playlist,
  playlistId,
  playlistPage,
  reply,
} from "./fixtures.ts"

const provider = youtubeRSS().providers[0]

test("YouTube links map to feed paths without network access when they name the channel", () => {
  const ref = (link: string) => provider.ref(new URL(link))
  expect(ref("https://www.youtube.com/@3Blue1Brown/videos")).toBe("3blue1brown")
  expect(ref("https://www.youtube.com/@%E3%83%86%E3%82%B9%E3%83%88")).toBe("テスト")
  expect(ref(`https://m.youtube.com/channel/${channelId}`)).toBe(channelId)
  expect(ref(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`)).toBe(channelId)
  expect(ref("https://youtu.be/aircAruvnKk")).toBeUndefined()
  expect(ref("https://www.youtube.com/watch?v=aircAruvnKk")).toBeUndefined()
  expect(provider.url("3blue1brown")?.href).toBe("https://www.youtube.com/@3blue1brown")
  expect(provider.url("@3blue1brown")?.href).toBe("https://www.youtube.com/@3blue1brown")
  expect(provider.url("not a channel")).toBeUndefined()
  expect(provider.url("a/b")).toBeUndefined()
  // A bare handle that looks like an ID is that ID; its `@` form is the handle.
  expect(provider.url(channelId)?.href).toBe(`https://www.youtube.com/channel/${channelId}`)
  expect(provider.url(`@${channelId}`)?.href).toBe(`https://www.youtube.com/@${channelId}`)
})

test("YouTube playlist links map to playlist feed paths", () => {
  const ref = (link: string) => provider.ref(new URL(link))
  expect(ref(`https://www.youtube.com/playlist?list=${playlistId}`)).toBe(playlistId)
  expect(ref(`https://www.youtube.com/playlist/?list=${playlistId}`)).toBe(playlistId)
  expect(ref(`https://www.youtube.com/watch?v=aircAruvnKk&list=${playlistId}&index=3`)).toBe(
    playlistId,
  )
  expect(ref(`https://youtu.be/aircAruvnKk?list=${playlistId}`)).toBe(playlistId)
  expect(ref(`https://music.youtube.com/playlist?list=${playlistId}`)).toBe(playlistId)
  expect(ref(`https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId}`)).toBe(playlistId)
  expect(provider.url(playlistId)?.href).toBe(`https://www.youtube.com/playlist?list=${playlistId}`)
  expect(provider.url("PL")?.href).toBe("https://www.youtube.com/@PL")
  // A video's list can be a mix or someone's likes, which have no public feed: the video still
  // names a channel, so only a playlist page maps them to a playlist.
  expect(ref(`https://www.youtube.com/watch?v=aircAruvnKk&list=RD${playlistId}`)).toBeUndefined()
  expect(ref(`https://www.youtube.com/watch?v=aircAruvnKk&list=LL${playlistId}`)).toBeUndefined()
  expect(ref(`https://www.youtube.com/playlist?list=RD${playlistId}`)).toBe(`RD${playlistId}`)
})

test("A playlist feed takes its name and image from the playlist, and its item kinds from links", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/playlist") return reply(playlistPage("Essence of linear algebra"))
    if (url.searchParams.get("playlist_id") === playlistId)
      return reply(
        playlist(
          [
            { id: "first", day: 1 },
            { id: "clip", day: 2, kind: "short" },
            { id: "stream", day: 3, kind: "live" },
          ],
          "Essence of linear algebra",
        ),
      )
    return undefined
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  expect(
    await Effect.runPromise(
      engine.locate(`https://www.youtube.com/watch?v=aircAruvnKk&list=${playlistId}&index=2`),
    ),
  ).toBe(`youtube/${playlistId}`)
  expect(
    await Effect.runPromise(engine.locate(`https://www.youtube.com/playlist?list=${playlistId}`)),
  ).toBe(`youtube/${playlistId}`)
  const source = await Effect.runPromise(engine.open("youtube", playlistId))
  expect(source).toMatchObject({
    key: playlistId,
    url: `https://www.youtube.com/playlist?list=${playlistId}`,
    name: "Essence of linear algebra",
    image: `https://i9.ytimg.com/s_p/${playlistId}/landscape_sddefault.jpg?sig=abc&rs=xyz`,
  })
  expect(source.feed?.map((entry) => [entry.kind, entry.url])).toEqual([
    ["live", "https://www.youtube.com/live/stream"],
    ["short", "https://www.youtube.com/shorts/clip"],
    ["video", "https://www.youtube.com/watch?v=first"],
  ])
  // The playlist's page once, then its one feed: no per-list requests.
  expect(requests).toHaveLength(2)

  const filtered = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS(), hideShorts(), hideLiveStreams(), rss()],
  })
  const filteredSource = await Effect.runPromise(filtered.open("youtube", playlistId))
  expect(filteredSource.feed?.map((entry) => entry.key)).toEqual(["youtube:first"])
})

test("A playlist whose page YouTube refuses still resolves through its feed", async () => {
  const { http } = fakeHttp((url) => {
    if (url.pathname === "/playlist") return reply("", 429)
    if (url.searchParams.get("playlist_id") === playlistId)
      return reply(playlist([{ id: "first", day: 1 }], "Essence of linear algebra"))
    return undefined
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  const source = await Effect.runPromise(engine.open("youtube", playlistId))
  expect(source).toMatchObject({ name: "Essence of linear algebra", image: null })
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:first"])
})

test("A playlist that doesn't exist is not found", async () => {
  const { http } = fakeHttp(() => undefined)
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  const error = await Effect.runPromise(Effect.flip(engine.open("youtube", playlistId)))
  expect(error._tag).toBe("NotFound")
})

test("A handle opens the same source with or without its @, and links locate to the bare handle", async () => {
  const { http, requests } = fakeHttp((url) =>
    url.pathname === "/@3blue1brown"
      ? reply(channelPage)
      : reply(playlist([{ id: "long", day: 1 }])),
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), rss()],
  })
  let checks = 0
  const counted = { beforeCreate: Effect.sync(() => void checks++) }
  expect(await Effect.runPromise(engine.locate("https://www.youtube.com/@3Blue1Brown"))).toBe(
    "youtube/3blue1brown",
  )
  const bare = await Effect.runPromise(engine.open("youtube", "3blue1brown", counted))
  const prefixed = await Effect.runPromise(engine.open("youtube", "@3blue1brown", counted))
  const linked = await Effect.runPromise(
    engine.openPath("https://www.youtube.com/@3blue1brown", counted),
  )
  expect(prefixed.id).toBe(bare.id)
  expect(linked.id).toBe(bare.id)
  expect(checks).toBe(1)
  // The second form is an alias of the first, so it isn't looked up again.
  expect(requests.filter((request) => request.endsWith("/@3blue1brown"))).toHaveLength(1)
  const rendered = await Effect.runPromise(engine.render(prefixed, "rss.xml", ""))
  expect(rendered.body).toContain("https://www.youtube.com/watch?v=long")
})

test("An @ form of a channel already known by its ID isn't a new source", async () => {
  const { http } = fakeHttp((url) =>
    url.pathname === "/@3blue1brown" || url.pathname === `/channel/${channelId}`
      ? reply(channelPage)
      : reply(playlist([{ id: "long", day: 1 }])),
  )
  const store = memoryStore()
  const plugins = [youtubeRSS({ lists: ["videos"] }), rss()]
  await Effect.runPromise(createEngine({ store, http, plugins }).open("youtube", channelId))
  let checks = 0
  const counted = { beforeCreate: Effect.sync(() => void checks++) }
  const engine = createEngine({ store, http, plugins })
  const source = await Effect.runPromise(engine.open("youtube", "@3blue1brown", counted))
  expect(source.key).toBe(channelId)
  expect(checks).toBe(0)
})

test("A video link resolves to its uploader's channel through oEmbed", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/oembed")
      return reply(JSON.stringify({ author_url: "https://www.youtube.com/@3blue1brown" }))
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    return undefined
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  expect(await Effect.runPromise(engine.locate("https://youtu.be/aircAruvnKk?si=tracking"))).toBe(
    `youtube/${channelId}`,
  )
  expect(requests[0]).toContain(encodeURIComponent("https://www.youtube.com/watch?v=aircAruvnKk"))
})

test("Feeds fetch each selected list, tag items by list and let filters drop Shorts and livestreams", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    const list = url.searchParams.get("playlist_id")
    if (list === `UULF${channelId.slice(2)}`) return reply(playlist([{ id: "long", day: 1 }]))
    if (list === `UUSH${channelId.slice(2)}`) return reply(playlist([{ id: "short", day: 3 }]))
    // Channels that never streamed have no live playlist.
    return undefined
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  const all = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  // The page names the channel; later refreshes follow what its videos say.
  expect(all.name).toBe("3Blue1Brown")
  expect(all.image).toBe("https://yt3.example/logo.jpg")
  expect(all.feed?.map((entry) => [entry.kind, entry.url])).toEqual([
    ["short", "https://www.youtube.com/shorts/short"],
    ["video", "https://www.youtube.com/watch?v=long"],
  ])
  expect(requests.filter((request) => request.includes("playlist_id"))).toHaveLength(3)

  const filtered = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS(), hideShorts(), hideLiveStreams(), rss()],
  })
  const source = await Effect.runPromise(filtered.open("youtube", "3blue1brown"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:long"])
  expect(source.items).toHaveLength(2)
})

test("Fetching only long-form videos makes one request per refresh", async () => {
  const { http, requests } = fakeHttp((url) =>
    url.pathname === "/@3blue1brown"
      ? reply(channelPage)
      : reply(playlist([{ id: "long", day: 1 }])),
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), rss()],
  })
  await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(requests.filter((request) => request.includes("playlist_id"))).toEqual([
    `GET https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${channelId.slice(2)}`,
  ])
})

test("YouTube refusing requests is a rate limit with its retry delay", async () => {
  const { http } = fakeHttp((url) =>
    url.pathname === "/@3blue1brown"
      ? reply(channelPage)
      : reply("", 429, { "retry-after": "120" }),
  )
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  const error = await Effect.runPromise(Effect.flip(engine.open("youtube", "3blue1brown")))
  expect(error).toMatchObject({ _tag: "RateLimited", retryAfter: 120_000 })
})

test("A channel's links point to its feeds elsewhere, like its podcast on Spotify", async () => {
  const { http } = fakeHttp((url) =>
    url.pathname === "/@3blue1brown"
      ? reply(channelPage)
      : reply(playlist([{ id: "long", day: 1 }])),
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      youtubeRSS({ lists: ["videos"] }),
      spotifyAPI({ clientId: "id", clientSecret: "secret" }),
      json(),
    ],
  })
  const source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(source.links).toEqual([
    "https://www.3blue1brown.com/",
    "https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF?si=abc",
    "https://www.youtube.com/@3b1bclips",
  ])
  const rendered = await Effect.runPromise(engine.render(source, "feed.json", ""))
  expect(JSON.parse(rendered.body)._everyrss.related).toEqual([
    "spotify/4JH4tybY1zX6e5hjCwU6gF",
    "youtube/3b1bclips",
  ])
})

test("Channel links are read whether the page embeds them as JSON or as an escaped string", async () => {
  const escaped =
    channelPage.replace(/<script[\s\S]*<\/script>/, "") +
    String.raw`<script>var data = "{\"sameAs\":[\"https:\/\/open.spotify.com\/show\/4JH4tybY1zX6e5hjCwU6gF\"]}"</script>`
  const links = async (page: string) => {
    const { http } = fakeHttp((url) =>
      url.pathname === "/@3blue1brown" ? reply(page) : reply(playlist([])),
    )
    const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
    return (await Effect.runPromise(engine.open("youtube", "3blue1brown"))).links
  }
  expect(await links(escaped)).toEqual(["https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF"])
  expect(await links(channelPage)).toContain("https://www.youtube.com/@3b1bclips")
})

interface VideoOptions {
  readonly live?: "upcoming" | "live"
  readonly endedAt?: string
  readonly scheduledStart?: string
  readonly duration?: string
  readonly language?: string
  readonly defaultLanguage?: string
}

const apiVideo = (id: string, options: VideoOptions = {}) => ({
  id,
  snippet: {
    title: `Video ${id}`,
    description: "Full description",
    channelId,
    channelTitle: "3Blue1Brown",
    publishedAt: "2026-11-02T12:00:00Z",
    thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/high.jpg` } },
    liveBroadcastContent: options.live ?? "none",
    ...(options.language === undefined ? {} : { defaultAudioLanguage: options.language }),
    ...(options.defaultLanguage === undefined ? {} : { defaultLanguage: options.defaultLanguage }),
  },
  contentDetails: { duration: options.duration ?? "PT1H2M3S" },
  liveStreamingDetails: {
    actualEndTime: options.endedAt,
    scheduledStartTime: options.scheduledStart,
  },
})
type ApiVideo = ReturnType<typeof apiVideo>

/** The Data API: channels, playlists and video details, answering only for known IDs. */
const api = (
  url: URL,
  playlists: ReadonlyMap<string, readonly string[]>,
  videos: ReadonlyMap<string, ApiVideo>,
) => {
  if (url.hostname !== "www.googleapis.com") return undefined
  if (url.pathname.endsWith("/channels"))
    return reply(
      JSON.stringify({
        items: [
          {
            id: channelId,
            snippet: {
              title: "3Blue1Brown",
              thumbnails: { high: { url: "https://yt3.example/high.jpg" } },
            },
          },
        ],
      }),
    )
  if (url.pathname.endsWith("/playlists"))
    return reply(
      JSON.stringify(
        url.searchParams.get("id") === playlistId
          ? {
              items: [
                {
                  id: playlistId,
                  snippet: {
                    title: "Essence of linear algebra",
                    thumbnails: { high: { url: "https://yt3.example/playlist.jpg" } },
                  },
                },
              ],
            }
          : { items: [] },
      ),
    )
  if (url.pathname.endsWith("/playlistItems")) {
    const id = url.searchParams.get("playlistId") ?? ""
    const ids = playlists.get(id) ?? playlists.get(id.slice(0, 4))
    return ids
      ? reply(JSON.stringify({ items: ids.map((videoId) => ({ contentDetails: { videoId } })) }))
      : reply("", 404)
  }
  if (url.pathname.endsWith("/videos")) {
    const ids = url.searchParams.get("id")?.split(",") ?? []
    return reply(JSON.stringify({ items: ids.flatMap((id) => videos.get(id) ?? []) }))
  }
  return undefined
}

test("In a fallback, YouTube's captcha switches to the Data API until YouTube's cooldown ends", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply("", 429)
    return (
      api(url, new Map([["UULF", ["long"]]]), new Map([["long", apiVideo("long")]])) ??
      reply(playlist([{ id: "rss", day: 1 }]))
    )
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      fallback([
        youtubeRSS({ lists: ["videos"] }),
        youtubeAPI({ apiKey: "key", lists: ["videos"] }),
      ]),
      rss(),
    ],
  })
  const source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(source).toMatchObject({
    key: channelId,
    name: "3Blue1Brown",
    image: "https://yt3.example/high.jpg",
  })
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:long"])
  expect(requests.some((request) => request.includes("playlist_id"))).toBe(false)
  expect(requests.some((request) => request.includes("forHandle=%403blue1brown"))).toBe(true)
})

test("The Data API gives 50-item pages with durations and live status, and drops deleted videos", async () => {
  const videos = new Map([
    ["long", apiVideo("long", { language: "es" })],
    [
      "stream",
      apiVideo("stream", {
        live: "upcoming",
        duration: "P0D",
        scheduledStart: "2026-11-05T18:00:00Z",
      }),
    ],
    [
      "replay",
      apiVideo("replay", {
        endedAt: "2026-11-01T00:00:00Z",
        scheduledStart: "2026-10-31T18:00:00Z",
      }),
    ],
    ["short", apiVideo("short", { duration: "PT45S", defaultLanguage: "en" })],
  ])
  const playlists = new Map([
    ["UULF", ["long", "short"]],
    ["UUSH", ["short"]],
    ["UULV", ["stream", "replay"]],
  ])
  const { http } = fakeHttp((url) => api(url, playlists, videos))
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeAPI({ apiKey: "key" }), json()],
  })
  let source = await Effect.runPromise(engine.open("youtube", channelId))
  const byKey = new Map(source.items.map((entry) => [entry.key, entry]))
  expect(byKey.get("youtube:long")).toMatchObject({
    kind: "video",
    duration: 3_723_000,
    description: "Full description",
    language: "es",
  })
  expect(byKey.get("youtube:short")).toMatchObject({
    kind: "short",
    url: "https://www.youtube.com/shorts/short",
    language: "en",
  })
  expect(byKey.get("youtube:stream")).toMatchObject({
    kind: "live",
    duration: null,
    metadata: {
      youtube: {
        videoId: "stream",
        liveStatus: "upcoming",
        scheduledStartTime: Date.UTC(2026, 10, 5, 18),
      },
    },
  })
  expect(byKey.get("youtube:replay")?.metadata).toEqual({
    youtube: { videoId: "replay", liveStatus: "ended" },
  })

  // "long" leaves the uploads page and is then deleted: the recheck finds it gone.
  playlists.set("UULF", ["short"])
  videos.delete("long")
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.items.map((entry) => entry.key)).not.toContain("youtube:long")
})

test("calendar.ics starts an upcoming stream at its scheduled time, not its page's date", async () => {
  const videos = new Map([
    ["soon", apiVideo("soon", { live: "upcoming", scheduledStart: "2026-11-05T18:00:00Z" })],
  ])
  const playlists = new Map([["UULF", ["soon"]]])
  const { http } = fakeHttp((url) => api(url, playlists, videos))
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeAPI({ apiKey: "key", lists: ["videos"] }), ical()],
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  const rendered = await Effect.runPromise(
    engine.render(source, "calendar.ics", "https://everyrss.com/youtube/calendar.ics"),
  )
  expect(rendered.body).toContain("DTSTART:20261105T180000Z")
})

test("hideShorts can drop unclassified YouTube items, and hideLiveStreams can keep replays", async () => {
  const videos = new Map([
    ["long", apiVideo("long")],
    ["replay", apiVideo("replay", { endedAt: "2026-11-01T00:00:00Z" })],
    ["soon", apiVideo("soon", { live: "upcoming" })],
  ])
  const playlists = new Map([
    ["UULF", ["long"]],
    ["UULV", ["replay", "soon"]],
  ])
  const { http } = fakeHttp((url) => api(url, playlists, videos))
  const keys = async (...plugins: Parameters<typeof createEngine>[0]["plugins"]) => {
    const engine = createEngine({
      store: memoryStore(),
      http,
      plugins: [youtubeAPI({ apiKey: "key" }), ...plugins, rss()],
    })
    const source = await Effect.runPromise(engine.open("youtube", channelId))
    return source.feed?.map((entry) => entry.key).sort()
  }
  expect(await keys(hideLiveStreams())).toEqual(["youtube:long"])
  expect(await keys(hideLiveStreams({ replays: "keep" }))).toEqual([
    "youtube:long",
    "youtube:replay",
  ])
  expect(await keys(hideShorts({ unknown: "drop" }))).toHaveLength(3)
})

test("The Data API serves a playlist with its name, image and item kinds", async () => {
  const videos = new Map([
    ["one", apiVideo("one", { duration: "PT10M" })],
    ["clip", apiVideo("clip", { duration: "PT45S" })],
    ["stream", apiVideo("stream", { live: "upcoming", duration: "P0D" })],
    ["replay", apiVideo("replay", { endedAt: "2026-11-01T00:00:00Z" })],
  ])
  const playlists = new Map([[playlistId, ["one", "clip", "stream", "replay"]]])
  const { http, requests } = fakeHttp((url) => api(url, playlists, videos))
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeAPI({ apiKey: "key" }), json()],
  })
  const source = await Effect.runPromise(engine.open("youtube", playlistId))
  expect(source).toMatchObject({
    key: playlistId,
    name: "Essence of linear algebra",
    image: "https://yt3.example/playlist.jpg",
  })
  const byKey = new Map(source.items.map((entry) => [entry.key, entry]))
  expect(byKey.get("youtube:one")).toMatchObject({ kind: "video", duration: 600_000 })
  expect(byKey.get("youtube:clip")).toMatchObject({
    kind: "short",
    url: "https://www.youtube.com/shorts/clip",
  })
  expect(byKey.get("youtube:stream")).toMatchObject({
    kind: "live",
    duration: null,
    metadata: { youtube: { videoId: "stream", liveStatus: "upcoming" } },
  })
  expect(byKey.get("youtube:replay")?.metadata).toEqual({
    youtube: { videoId: "replay", liveStatus: "ended" },
  })
  expect(requests.some((request) => request.includes("UULF"))).toBe(false)

  const filtered = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeAPI({ apiKey: "key" }), hideShorts(), hideLiveStreams(), rss()],
  })
  const kept = await Effect.runPromise(filtered.open("youtube", playlistId))
  expect(kept.feed?.map((entry) => entry.key)).toEqual(["youtube:one"])
  const replays = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      youtubeAPI({ apiKey: "key" }),
      hideShorts(),
      hideLiveStreams({ replays: "keep" }),
      rss(),
    ],
  })
  const withReplays = await Effect.runPromise(replays.open("youtube", playlistId))
  expect(withReplays.feed?.map((entry) => entry.key).sort()).toEqual([
    "youtube:one",
    "youtube:replay",
  ])
})

test("In a fallback, a playlist's captcha switches to the Data API", async () => {
  const videos = new Map([["one", apiVideo("one")]])
  const playlists = new Map([[playlistId, ["one"]]])
  const { http } = fakeHttp((url) => api(url, playlists, videos) ?? reply("", 429))
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [fallback([youtubeRSS(), youtubeAPI({ apiKey: "key" })]), rss()],
  })
  const source = await Effect.runPromise(engine.open("youtube", playlistId))
  expect(source.name).toBe("Essence of linear algebra")
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:one"])
})

test("A channel ID still resolves through its feed when YouTube answers with a captcha", async () => {
  const { http } = fakeHttp((url) => {
    if (url.pathname.startsWith("/channel/")) return reply("", 429)
    if (url.searchParams.get("channel_id") === channelId)
      return reply(
        playlist([{ id: "long", day: 1 }]).replace(
          "<title>Videos</title>",
          "<title>3Blue1Brown</title>",
        ),
      )
    return reply(playlist([{ id: "long", day: 1 }]))
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), rss()],
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source).toMatchObject({ name: "3Blue1Brown", image: null, links: [] })
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:long"])
})

test("A captcha on a channel's page and no feed fail upstream, not as a missing channel", async () => {
  const { http } = fakeHttp((url) =>
    url.pathname.startsWith("/channel/") ? reply("", 429) : undefined,
  )
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  const error = await Effect.runPromise(Effect.flip(engine.open("youtube", channelId)))
  expect(error._tag).toBe("UpstreamError")
})

test("Feeds that answer 404 for a channel or playlist that exists fail upstream, so a fallback moves on", async () => {
  const state = { feeds: true }
  const { http } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    if (url.pathname === "/playlist") return reply(playlistPage("Essence of linear algebra"))
    if (url.pathname === "/feeds/videos.xml")
      return state.feeds ? reply(playlist([{ id: "long", day: 1 }])) : reply("", 404)
    return undefined
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtubeRSS(), rss()] })
  const channel = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  const list = await Effect.runPromise(engine.open("youtube", playlistId))
  state.feeds = false
  for (const source of [channel, list])
    expect(await Effect.runPromise(Effect.flip(engine.refresh(source)))).toMatchObject({
      _tag: "UpstreamError",
    })
})

test("A channel that never posted to the lists asked for is an empty feed, as its own feed says", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    if (url.searchParams.get("channel_id") === channelId) return reply(playlist([]))
    return undefined
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["live"] }), rss()],
  })
  const source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(source.items).toEqual([])
  expect(requests.filter((request) => request.includes("/feeds/"))).toHaveLength(2)
})

/** The Data API's videos.list with contentDetails and liveStreamingDetails, for `durations()`. */
const contentDetails = (
  url: URL,
  lengths: ReadonlyMap<string, string>,
  live: ReadonlyMap<string, Record<string, string>> = new Map(),
) => {
  if (url.hostname !== "www.googleapis.com" || !url.pathname.endsWith("/videos")) return undefined
  const ids = url.searchParams.get("id")?.split(",") ?? []
  return reply(
    JSON.stringify({
      items: ids.flatMap((id) => {
        const duration = lengths.get(id)
        const details = live.get(id)
        return duration === undefined
          ? []
          : [
              {
                id,
                contentDetails: { duration },
                ...(details === undefined ? {} : { liveStreamingDetails: details }),
              },
            ]
      }),
    }),
  )
}

const durationLookups = (requests: readonly string[]) =>
  requests
    .filter((request) =>
      request.includes("/youtube/v3/videos?part=contentDetails,liveStreamingDetails&"),
    )
    .map((request) => new URL(request.slice(4)).searchParams.get("id")?.split(",") ?? [])

test("durations fills in RSS videos' durations with one call per 50 new videos, saved", async () => {
  expect(YouTube.durations).toBe(Effectful.YouTube.durations)
  let entries = Array.from({ length: 55 }, (_, index) => ({
    id: `v${index}`,
    day: 1 + (index % 28),
  }))
  const lengths = new Map(entries.map((entry, index) => [entry.id, `PT${index + 1}M`]))
  let renamed = false
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    const feed = playlist(entries)
    return (
      contentDetails(url, lengths) ??
      reply(renamed ? feed.replace("<title>v0 &amp; more", "<title>Renamed") : feed)
    )
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), durations({ apiKey: "key" }), json()],
    limit: 100,
  })
  let source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(durationLookups(requests).map((ids) => ids.length)).toEqual([50, 5])
  const byKey = new Map(source.feed?.map((entry) => [entry.key, entry]))
  expect(byKey.get("youtube:v0")?.duration).toBe(60_000)
  expect(byKey.get("youtube:v54")?.duration).toBe(55 * 60_000)
  // Raw items stay as upstream gave them; the feed carries the durations.
  expect(source.items.every((entry) => entry.duration === null)).toBe(true)

  // A refresh looks up only the new video, and saved durations don't freeze renamed titles.
  requests.length = 0
  entries = [{ id: "new", day: 28 }, ...entries]
  lengths.set("new", "PT1H")
  renamed = true
  source = await Effect.runPromise(engine.refresh(source))
  expect(durationLookups(requests)).toEqual([["new"]])
  const refreshed = new Map(source.feed?.map((entry) => [entry.key, entry]))
  expect(refreshed.get("youtube:new")?.duration).toBe(3_600_000)
  expect(refreshed.get("youtube:v0")).toMatchObject({ title: "Renamed", duration: 60_000 })

  requests.length = 0
  await Effect.runPromise(engine.refresh(source))
  expect(durationLookups(requests)).toEqual([])
  const long = await Effect.runPromise(
    engine.render(source, "feed.json", "https://everyrss.com/youtube/3blue1brown/feed.json", {
      query: new URLSearchParams({ min: "50m" }),
    }),
  )
  expect(long.body).toContain("youtube:new")
  expect(long.body).not.toContain("youtube:v0")
})

test("durations leaves durations unknown when the API fails, and tries again next refresh", async () => {
  let failing = true
  const lengths = new Map([
    ["long", "PT20M"],
    // Upcoming streams have no duration yet.
    ["soon", "P0D"],
  ])
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    if (url.hostname === "www.googleapis.com" && failing)
      return reply(JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }), 403)
    return (
      contentDetails(url, lengths) ??
      reply(
        playlist([
          { id: "long", day: 1 },
          { id: "soon", day: 2 },
        ]),
      )
    )
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), durations({ apiKey: "key" }), json()],
  })
  let source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(source.feed?.map((entry) => entry.duration)).toEqual([null, null])
  failing = false
  requests.length = 0
  source = await Effect.runPromise(engine.refresh(source))
  expect(durationLookups(requests)).toEqual([["soon", "long"]])
  expect(source.feed?.map((entry) => [entry.key, entry.duration])).toEqual([
    ["youtube:soon", null],
    ["youtube:long", 1_200_000],
  ])
  requests.length = 0
  source = await Effect.runPromise(engine.refresh(source))
  expect(durationLookups(requests)).toEqual([["soon"]])
})

test("durations marks premieres that haven't started, rechecking them until they have", async () => {
  const lengths = new Map([
    ["long", "PT20M"],
    // YouTube can know a premiere's length before it starts.
    ["premiere", "PT10M"],
  ])
  const live = new Map<string, Record<string, string>>([
    ["premiere", { scheduledStartTime: "2026-11-05T18:00:00Z" }],
  ])
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    return (
      contentDetails(url, lengths, live) ??
      reply(
        playlist([
          { id: "long", day: 1 },
          { id: "premiere", day: 2 },
        ]),
      )
    )
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      youtubeRSS({ lists: ["videos"] }),
      durations({ apiKey: "key" }),
      hideUpcoming(),
      json(),
    ],
  })
  let source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:long"])

  const shown = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), durations({ apiKey: "key" }), json()],
  })
  const all = await Effect.runPromise(shown.open("youtube", "3blue1brown"))
  expect(all.feed?.[0]).toMatchObject({
    key: "youtube:premiere",
    duration: null,
    metadata: {
      youtube: {
        videoId: "premiere",
        liveStatus: "upcoming",
        scheduledStartTime: Date.UTC(2026, 10, 5, 18),
      },
    },
  })

  // Still upcoming: looked up again, and still hidden.
  requests.length = 0
  source = await Effect.runPromise(engine.refresh(source))
  expect(durationLookups(requests)).toEqual([["premiere"]])
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:long"])

  // Playing now: shown, still without a duration.
  live.set("premiere", {
    scheduledStartTime: "2026-11-05T18:00:00Z",
    actualStartTime: "2026-11-05T18:01:00Z",
  })
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.[0]).toMatchObject({
    key: "youtube:premiere",
    duration: null,
    metadata: { youtube: { liveStatus: "live" } },
  })

  // Premiered: shown with its duration, saved, and never looked up again.
  live.set("premiere", {
    scheduledStartTime: "2026-11-05T18:00:00Z",
    actualStartTime: "2026-11-05T18:01:00Z",
    actualEndTime: "2026-11-05T18:11:00Z",
  })
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.[0]).toMatchObject({
    key: "youtube:premiere",
    duration: 600_000,
    metadata: { youtube: { videoId: "premiere" } },
  })
  requests.length = 0
  source = await Effect.runPromise(engine.refresh(source))
  expect(durationLookups(requests)).toEqual([])
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:premiere", "youtube:long"])
})

test("hideUpcoming hides only upcoming YouTube items", async () => {
  expect(YouTube.hideUpcoming).toBe(Effectful.YouTube.hideUpcoming)
  const { http } = fakeHttp((url) =>
    api(
      url,
      new Map([
        ["UULF", ["long"]],
        ["UULV", ["stream", "replay"]],
      ]),
      new Map([
        ["long", apiVideo("long")],
        [
          "stream",
          apiVideo("stream", { live: "upcoming", scheduledStart: "2026-11-05T18:00:00Z" }),
        ],
        ["replay", apiVideo("replay", { endedAt: "2026-11-01T12:00:00Z" })],
      ]),
    ),
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeAPI({ apiKey: "key" }), hideUpcoming(), rss()],
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.map((entry) => entry.key).sort()).toEqual(["youtube:long", "youtube:replay"])
})

test("durations skips videos that already have one, such as from the Data API", async () => {
  const { http, requests } = fakeHttp((url) =>
    api(url, new Map([["UULF", ["long"]]]), new Map([["long", apiVideo("long")]])),
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      youtubeAPI({ apiKey: "key", lists: ["videos"] }),
      durations({ apiKey: "key" }),
      json(),
    ],
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.duration).toBe(3_723_000)
  expect(durationLookups(requests)).toEqual([])
})
