import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import * as Effectful from "../src/effect/index.ts"
import { rss } from "../src/formats.ts"
import type { HttpReply } from "../src/http.ts"
import { YouTube } from "../src/index.ts"
import type { Plugin } from "../src/plugin-core.ts"
import type { Item } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import { fallback } from "../src/utils.ts"
import {
  hideLiveStreams,
  hideShorts,
  hideUpcoming,
  youtubeAPI,
  youtubePage,
  youtubeRSS,
} from "../src/youtube.ts"
import { channelId, channelPage, fakeHttp, playlistId, reply } from "./fixtures.ts"

const fixture = (name: string) => Bun.file(new URL(`fixtures/${name}`, import.meta.url)).text()
// Real pages from December 2026, trimmed to a few videos: 3Blue1Brown's Videos and Shorts tabs,
// ABC News's Live tab and the "Essence of linear algebra" playlist.
const videosTab = await fixture("youtube-page-videos.html")
const shortsTab = await fixture("youtube-page-shorts.html")
const streamsTab = await fixture("youtube-page-streams.html")
const playlistTab = await fixture("youtube-page-playlist.html")
// What YouTube's player endpoint said about each of their videos, trimmed to what's read.
const players: Record<string, Player> = JSON.parse(await fixture("youtube-player.json"))
// 3Blue1Brown's long-form uploads feed at the same time, trimmed to its three newest videos.
const uploadsFeed = await fixture("youtube-rss-videos.xml")
const abc = "UCBi2mrWuNuyYy4gbM6fU18Q"
const clientVersion = "2.20261206.00.00"
const liveBadge = '{"text":"LIVE","badgeStyle":"THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE"}'

interface Player {
  readonly videoDetails: Record<string, unknown>
  readonly microformat: { readonly playerMicroformatRenderer: Record<string, unknown> }
}

/** YouTube's pages, player endpoint and feeds, answering from the fixtures until told otherwise. */
function upstream(...plugins: Plugin[]) {
  const state = {
    pages: {
      [`/channel/${channelId}`]: channelPage,
      "/@3blue1brown": channelPage,
      [`/channel/${channelId}/videos`]: videosTab,
      [`/channel/${channelId}/shorts`]: shortsTab,
      // A channel that never streamed gets its Home tab instead.
      [`/channel/${channelId}/streams`]: videosTab
        .replace('"title":"Videos","selected":true', '"title":"Videos"')
        .replace('"title":"Home"', '"title":"Home","selected":true'),
      [`/channel/${abc}`]: channelPage
        .replace(channelId, abc)
        .replace("3Blue1Brown &amp; Friends", "ABC News"),
      [`/channel/${abc}/streams`]: streamsTab,
      "/playlist": playlistTab,
    } as Record<string, string>,
    players: { ...players },
    feed: uploadsFeed,
    feeds: "up" as "up" | "down",
    page: (_path: string): HttpReply | undefined => undefined,
    player: (_id: string): HttpReply | undefined => undefined,
  }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.pathname === "/youtubei/v1/player") {
      const body = JSON.parse(request.body ?? "{}")
      expect(body.context.client).toEqual({ clientName: "WEB", clientVersion, hl: "en" })
      const id: string = body.videoId
      const found = state.players[id]
      return state.player(id) ?? reply(found === undefined ? "{}" : JSON.stringify(found))
    }
    if (url.pathname === "/feeds/videos.xml") {
      if (state.feeds === "down") return reply("", 503)
      return url.searchParams.get("playlist_id") === `UULF${channelId.slice(2)}`
        ? reply(state.feed)
        : reply("", 404)
    }
    const page = state.pages[url.pathname]
    return state.page(url.pathname) ?? (page === undefined ? undefined : reply(page))
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [...plugins, rss()] })
  const lookups = () =>
    requests
      .filter((request) => request.includes("/youtubei/v1/player"))
      .map((request) => request.slice(5))
  const pageReads = () => requests.filter((request) => /\/channel\/[\w-]+\/\w+$/.test(request))
  return { state, engine, requests, lookups, pageReads }
}

const byKey = (items: readonly Item[]) => new Map(items.map((item) => [item.key, item]))
const failureOf = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect))
const keys = (items: readonly Item[] | null | undefined) => items?.map((item) => item.key)

test("A channel's lists come from its tabs, each new video dated by the player endpoint", async () => {
  const { engine, lookups } = upstream(youtubePage({ lists: ["videos", "shorts"] }))
  const source = await Effect.runPromise(engine.open("youtube", "3blue1brown"))
  expect(source).toMatchObject({ key: channelId, name: "3Blue1Brown" })
  expect(source.items.map((item) => [item.key, item.kind])).toEqual([
    ["youtube:jDa0PE8k-5o", "short"],
    ["youtube:zqzk43bSdDI", "video"],
    ["youtube:qbsb9DpdZ6s", "video"],
    ["youtube:0IZcjWtWmDA", "short"],
    ["youtube:LKrwhjOI8Nc", "video"],
  ])
  expect(byKey(source.items).get("youtube:zqzk43bSdDI")).toEqual({
    key: "youtube:zqzk43bSdDI",
    url: "https://www.youtube.com/watch?v=zqzk43bSdDI",
    title: "We've been asking: “What if AI solved the Riemann Hypothesis?”",
    description: expect.stringMatching(/^Hypothetical no more\n/),
    author: "3Blue1Brown",
    // 2026-11-21T18:02:12-08:00 on the page: the second the feed and the Data API give.
    publishedAt: Date.UTC(2026, 10, 22, 2, 2, 12),
    duration: 819_000,
    image: "https://i.ytimg.com/vi/zqzk43bSdDI/hqdefault.jpg",
    kind: "video",
    metadata: { youtube: { videoId: "zqzk43bSdDI", liveStatus: "none" } },
  })
  expect(byKey(source.items).get("youtube:jDa0PE8k-5o")).toMatchObject({
    url: "https://www.youtube.com/shorts/jDa0PE8k-5o",
    duration: 60_000,
  })
  expect(lookups()).toHaveLength(5)

  // Videos the feed has aren't looked up again.
  const next = await Effect.runPromise(engine.refresh(source))
  expect(next.items).toEqual(source.items)
  expect(lookups()).toHaveLength(5)

  const filtered = upstream(youtubePage({ lists: ["videos", "shorts"] }), hideShorts())
  const long = await Effect.runPromise(filtered.engine.open("youtube", channelId))
  expect(keys(long.feed)).toEqual([
    "youtube:zqzk43bSdDI",
    "youtube:qbsb9DpdZ6s",
    "youtube:LKrwhjOI8Nc",
  ])
})

test("The page, the feed and the Data API give a video the same item, apart from what each lacks", async () => {
  const page = await Effect.runPromise(
    upstream(youtubePage({ lists: ["videos"] })).engine.open("youtube", channelId),
  )
  const feed = await Effect.runPromise(
    upstream(youtubeRSS({ lists: ["videos"] })).engine.open("youtube", channelId),
  )
  const fromPage = byKey(page.items)
  expect(keys(feed.items)).toEqual(keys(page.items))
  for (const item of feed.items) {
    const { image, duration, metadata, ...rest } = fromPage.get(item.key)!
    // The feed has no durations or live status, and puts thumbnails on numbered hosts.
    expect(item).toMatchObject({ ...rest, duration: null })
    expect(item.metadata).toEqual({ youtube: { videoId: item.key.slice(8) } })
    expect(metadata).toEqual({ youtube: { videoId: item.key.slice(8), liveStatus: "none" } })
    expect(item.image?.replace(/^https:\/\/i\d\./, "https://i.")).toBe(image!)
    expect(duration).toBeGreaterThan(0)
  }

  // What the Data API says about the newest one, which has a larger thumbnail.
  const video = fromPage.get("youtube:zqzk43bSdDI")!
  const thumbnail = (size: string) => ({ url: `https://i.ytimg.com/vi/zqzk43bSdDI/${size}.jpg` })
  const { http } = fakeHttp((url) => {
    if (url.pathname.endsWith("/channels"))
      return reply(
        JSON.stringify({ items: [{ id: channelId, snippet: { title: "3Blue1Brown" } }] }),
      )
    if (url.pathname.endsWith("/playlistItems"))
      return reply(JSON.stringify({ items: [{ contentDetails: { videoId: "zqzk43bSdDI" } }] }))
    if (!url.pathname.endsWith("/videos")) return undefined
    const snippet = {
      title: video.title,
      description: video.description,
      channelId,
      channelTitle: "3Blue1Brown",
      publishedAt: "2026-11-22T02:02:12Z",
      thumbnails: { high: thumbnail("hqdefault"), maxres: thumbnail("maxresdefault") },
      liveBroadcastContent: "none",
    }
    const details = { duration: "PT13M39S" }
    return reply(
      JSON.stringify({ items: [{ id: "zqzk43bSdDI", snippet, contentDetails: details }] }),
    )
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeAPI({ apiKey: "key", lists: ["videos"] }), rss()],
  })
  const fromAPI = await Effect.runPromise(engine.open("youtube", channelId))
  expect(fromAPI.items).toEqual([
    { ...video, image: "https://i.ytimg.com/vi/zqzk43bSdDI/maxresdefault.jpg" },
  ])
})

test("In a fallback, the page runs only when the feeds fail, and keeps what they said", async () => {
  const { engine, state, lookups, pageReads } = upstream(
    fallback([youtubeRSS({ lists: ["videos"] }), youtubePage({ lists: ["videos"] })]),
  )
  state.feed = uploadsFeed.replace(/<entry>\s*<id>yt:video:zqzk43bSdDI[\s\S]*?<\/entry>/, "")
  const first = await Effect.runPromise(engine.open("youtube", channelId))
  expect(keys(first.items)).toEqual(["youtube:qbsb9DpdZ6s", "youtube:LKrwhjOI8Nc"])
  expect(pageReads()).toEqual([])

  state.feeds = "down"
  const next = await Effect.runPromise(engine.refresh(first))
  expect(pageReads()).toHaveLength(1)
  expect(lookups()).toEqual(["https://www.youtube.com/youtubei/v1/player?prettyPrint=false"])
  expect(keys(next.items)).toEqual([
    "youtube:zqzk43bSdDI",
    "youtube:qbsb9DpdZ6s",
    "youtube:LKrwhjOI8Nc",
  ])
  expect(byKey(next.items).get("youtube:zqzk43bSdDI")?.duration).toBe(819_000)
  // Videos the feeds gave keep everything they said, and gain the length their thumbnail shows.
  const before = byKey(first.items)
  for (const item of next.items.slice(1))
    expect(item).toEqual({ ...before.get(item.key)!, duration: expect.any(Number) })
  expect(next.items.slice(1).map((item) => item.duration)).toEqual([2_245_000, 2_444_000])

  state.feeds = "up"
  await Effect.runPromise(engine.refresh(next))
  expect(pageReads()).toHaveLength(1)
})

test("A feed starts with the 15 newest videos, and older ones aren't added later", async () => {
  const { engine, state, lookups } = upstream(youtubePage({ lists: ["videos"] }))
  const ids = Array.from({ length: 17 }, (_, index) => `video${String(index).padStart(6, "0")}`)
  const lockup =
    /\{"richItemRenderer":\{"content":\{"lockupViewModel":.*?"contentId":"zqzk43bSdDI".*?\}\}\}\}/.exec(
      videosTab,
    )![0]
  state.pages[`/channel/${channelId}/videos`] = videosTab.replace(
    lockup,
    ids.map((id) => lockup.replace("zqzk43bSdDI", id)).join(","),
  )
  const template = players.zqzk43bSdDI!
  ids.forEach((id, index) => {
    state.players[id] = {
      videoDetails: { ...template.videoDetails, videoId: id },
      microformat: {
        playerMicroformatRenderer: {
          ...template.microformat.playerMicroformatRenderer,
          publishDate: `2026-11-${String(20 - index).padStart(2, "0")}T12:00:00-08:00`,
        },
      },
    }
  })
  const first = await Effect.runPromise(engine.open("youtube", channelId))
  expect(keys(first.items)).toEqual(ids.slice(0, 15).map((id) => `youtube:${id}`))
  const next = await Effect.runPromise(engine.refresh(first))
  expect(next.items).toEqual(first.items)
  expect(lookups()).toHaveLength(15)

  // A new upload is ahead of everything the feed has.
  state.pages[`/channel/${channelId}/videos`] = videosTab.replace(
    lockup,
    ["newest00000", ...ids].map((id) => lockup.replace("zqzk43bSdDI", id)).join(","),
  )
  state.players.newest00000 = {
    ...template,
    videoDetails: { ...template.videoDetails, videoId: "newest00000" },
  }
  const latest = await Effect.runPromise(engine.refresh(next))
  expect(lookups()).toHaveLength(16)
  expect(latest.items[0]?.key).toBe("youtube:newest00000")
})

test("Livestreams come with their live status, and known ones end once their list shows a length", async () => {
  const { engine, state, lookups } = upstream(youtubePage({ lists: ["live"] }))
  const source = await Effect.runPromise(engine.open("youtube", abc))
  expect(source.name).toBe("ABC News")
  const items = byKey(source.items)
  expect(items.get("youtube:kn8kmN4JITM")).toMatchObject({
    kind: "live",
    duration: null,
    publishedAt: Date.UTC(2026, 10, 30, 18, 31, 23),
    metadata: {
      youtube: {
        videoId: "kn8kmN4JITM",
        liveStatus: "live",
        scheduledStartTime: Date.UTC(2026, 11, 8, 10, 58, 39),
      },
    },
  })
  expect(items.get("youtube:dV-o8miGJLU")).toMatchObject({
    kind: "live",
    duration: 1_271_000,
    metadata: { youtube: { videoId: "dV-o8miGJLU", liveStatus: "ended" } },
  })

  state.pages[`/channel/${abc}/streams`] = streamsTab.replace(
    liveBadge,
    '{"text":"11:54:57","badgeStyle":"THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT"}',
  )
  const next = await Effect.runPromise(engine.refresh(source))
  expect(lookups()).toHaveLength(3)
  expect(byKey(next.items).get("youtube:kn8kmN4JITM")).toEqual({
    ...items.get("youtube:kn8kmN4JITM")!,
    duration: 42_897_000,
    metadata: { youtube: { videoId: "kn8kmN4JITM", liveStatus: "ended" } },
  })
})

test("Upcoming premieres and streams are known, so hideUpcoming and hideLiveStreams work", async () => {
  const setup = (...steps: Plugin[]) => {
    const fixture = upstream(youtubePage({ lists: ["live"] }), ...steps)
    const { isLive: _, ...details } = players.KQhNZQ_Uag8!.videoDetails
    fixture.state.players.KQhNZQ_Uag8 = {
      videoDetails: { ...details, isUpcoming: true },
      microformat: {
        playerMicroformatRenderer: {
          ...players.KQhNZQ_Uag8!.microformat.playerMicroformatRenderer,
          liveBroadcastDetails: { isLiveNow: false, startTimestamp: "2026-12-10T18:00:00+00:00" },
        },
      },
    }
    return fixture
  }
  const all = await Effect.runPromise(setup().engine.open("youtube", abc))
  expect(byKey(all.items).get("youtube:KQhNZQ_Uag8")).toMatchObject({
    duration: null,
    metadata: {
      youtube: { liveStatus: "upcoming", scheduledStartTime: Date.UTC(2026, 11, 10, 18) },
    },
  })
  const started = await Effect.runPromise(setup(hideUpcoming()).engine.open("youtube", abc))
  expect(keys(started.feed)).toEqual(["youtube:dV-o8miGJLU", "youtube:kn8kmN4JITM"])
  const replays = await Effect.runPromise(
    setup(hideLiveStreams({ replays: "keep" })).engine.open("youtube", abc),
  )
  expect(keys(replays.feed)).toEqual(["youtube:dV-o8miGJLU"])
})

test("Members-only videos are left out, as the feeds and the Data API leave them out", async () => {
  const { engine, state, lookups } = upstream(youtubePage({ lists: ["videos"] }))
  state.pages[`/channel/${channelId}/videos`] = videosTab.replace(
    '"metadataRows":[',
    '"metadataRows":[{"badges":[{"badgeViewModel":{"badgeText":"Members only","badgeStyle":"BADGE_MEMBERS_ONLY"}}]},',
  )
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(keys(source.items)).toEqual(["youtube:qbsb9DpdZ6s", "youtube:LKrwhjOI8Nc"])
  expect(lookups()).toHaveLength(2)
})

test("A channel without a list, such as one that never streamed, has nothing on it", async () => {
  const { engine, lookups } = upstream(youtubePage({ lists: ["live"] }))
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.items).toEqual([])
  expect(lookups()).toEqual([])
})

test("A playlist's videos say their own kind, and its page names it", async () => {
  const { engine } = upstream(youtubePage())
  const source = await Effect.runPromise(engine.open("youtube", playlistId))
  expect(source).toMatchObject({ key: playlistId, name: "Essence of linear algebra" })
  expect(source.items.map((item) => [item.key, item.kind, item.author])).toEqual([
    ["youtube:k7RM-ot2NWY", "video", "3Blue1Brown"],
    ["youtube:fNk_zzaMoSs", "video", "3Blue1Brown"],
  ])
})

test("Videos the player can't date wait for the next refresh, unless none could be dated", async () => {
  const { engine, state, lookups } = upstream(youtubePage({ lists: ["videos"] }))
  const dateless = players.qbsb9DpdZ6s!
  state.players.qbsb9DpdZ6s = {
    ...dateless,
    microformat: {
      playerMicroformatRenderer: {
        ...dateless.microformat.playerMicroformatRenderer,
        publishDate: "2026-11-17",
      },
    },
  }
  state.player = (id) => (id === "LKrwhjOI8Nc" ? reply("", 500) : undefined)
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(keys(source.items)).toEqual(["youtube:zqzk43bSdDI"])

  state.player = () => reply("", 500)
  state.pages[`/channel/${channelId}/videos`] = videosTab.replaceAll("LKrwhjOI8Nc", "newVideo000")
  expect(await failureOf(engine.refresh(source))).toMatchObject({ _tag: "UpstreamError" })
  expect(lookups()).toHaveLength(5)
})

test("The player endpoint refusing a request fails upstream, and limiting it is a rate limit", async () => {
  const { engine, state } = upstream(youtubePage({ lists: ["videos"] }))
  state.player = () => reply('{"error":{"code":404}}', 404)
  expect(await failureOf(engine.open("youtube", channelId))).toMatchObject({
    _tag: "UpstreamError",
  })
  state.player = () => reply("", 429, { "retry-after": "60" })
  expect(await failureOf(engine.open("youtube", channelId))).toMatchObject({
    _tag: "RateLimited",
  })
})

const consent: HttpReply = {
  ...reply('<form action="https://consent.youtube.com/save" method="POST"></form>'),
  url: "https://consent.youtube.com/m?continue=https%3A%2F%2Fwww.youtube.com%2F",
}
const captcha: HttpReply = {
  ...reply("<html>unusual traffic</html>", 429),
  url: "https://www.google.com/sorry/index?continue=https://www.youtube.com/",
}
const missing = `<script>var ytInitialData = {"alerts":[{"alertRenderer":{"type":"ERROR","text":{"simpleText":"This channel does not exist."}}}]};</script>`

test("Consent pages, captchas and changed pages fail upstream, and missing channels aren't found", async () => {
  const failure = async (answer: HttpReply, path = `/channel/${channelId}/videos`) => {
    const { engine, state } = upstream(youtubePage({ lists: ["videos"] }))
    state.page = (requested) => (requested === path ? answer : undefined)
    return failureOf(engine.open("youtube", channelId))
  }
  expect(await failure(consent)).toMatchObject({
    _tag: "UpstreamError",
    message: "YouTube answered with its cookie consent page",
  })
  expect(await failure(captcha)).toMatchObject({
    _tag: "UpstreamError",
    message: "YouTube answered with a captcha",
  })
  expect(await failure(reply("<html></html>"))).toMatchObject({
    _tag: "UpstreamError",
    message: "YouTube's page changed",
  })
  expect(await failure(reply("", 429))).toMatchObject({ _tag: "RateLimited" })
  expect(await failure(reply(missing))).toMatchObject({ _tag: "NotFound" })
  // Finding the channel reads its page too.
  expect(await failure(consent, `/channel/${channelId}`)).toMatchObject({
    _tag: "UpstreamError",
  })
  expect(await failure(reply(missing), `/channel/${channelId}`)).toMatchObject({
    _tag: "NotFound",
  })
})

test("A playlist that doesn't exist is not found, and one behind a captcha fails upstream", async () => {
  const { engine, state } = upstream(youtubePage())
  state.page = () =>
    reply(
      `<script>var ytInitialData = {"alerts":[{"alertRenderer":{"type":"ERROR","text":{"runs":[{"text":"The playlist does not exist."}]}}}]};</script>`,
    )
  expect(await failureOf(engine.open("youtube", playlistId))).toMatchObject({ _tag: "NotFound" })
  state.page = () => captcha
  expect(await failureOf(engine.open("youtube", playlistId))).toMatchObject({
    _tag: "UpstreamError",
  })
})

test("YouTube.page is in both entry points", () => {
  expect(YouTube.page).toBe(youtubePage)
  expect(Effectful.YouTube.page).toBe(youtubePage)
})
