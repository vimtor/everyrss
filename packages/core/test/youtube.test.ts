import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine, memoryStore } from "../src/index.ts"
import { json, rss } from "../src/formats.ts"
import { spotify } from "../src/spotify.ts"
import { hideLiveStreams, hideShorts, youtube } from "../src/youtube.ts"
import { channelId, channelPage, fakeHttp, playlist, reply } from "./fixtures.ts"

const provider = youtube().providers[0]

test("YouTube links map to feed paths without network access when they name the channel", () => {
  const ref = (link: string) => provider.ref(new URL(link))
  expect(ref("https://www.youtube.com/@3Blue1Brown/videos")).toBe("@3blue1brown")
  expect(ref(`https://m.youtube.com/channel/${channelId}`)).toBe(channelId)
  expect(ref(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`)).toBe(channelId)
  expect(ref("https://youtu.be/aircAruvnKk")).toBeUndefined()
  expect(ref("https://www.youtube.com/watch?v=aircAruvnKk")).toBeUndefined()
  expect(provider.url("@3blue1brown")?.href).toBe("https://www.youtube.com/@3blue1brown")
  expect(provider.url("not a channel")).toBeUndefined()
})

test("A video link resolves to its uploader's channel through oEmbed", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/oembed")
      return reply(JSON.stringify({ author_url: "https://www.youtube.com/@3blue1brown" }))
    if (url.pathname === "/@3blue1brown") return reply(channelPage)
    return undefined
  })
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtube(), rss()] })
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
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtube(), rss()] })
  const all = await Effect.runPromise(engine.open("youtube", "@3blue1brown"))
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
    plugins: [youtube(), hideShorts(), hideLiveStreams(), rss()],
  })
  const source = await Effect.runPromise(filtered.open("youtube", "@3blue1brown"))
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
    plugins: [youtube({ lists: ["videos"] }), rss()],
  })
  await Effect.runPromise(engine.open("youtube", "@3blue1brown"))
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
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtube(), rss()] })
  const error = await Effect.runPromise(Effect.flip(engine.open("youtube", "@3blue1brown")))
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
      youtube({ lists: ["videos"] }),
      spotify({ clientId: "id", clientSecret: "secret" }),
      json(),
    ],
  })
  const source = await Effect.runPromise(engine.open("youtube", "@3blue1brown"))
  expect(source.links).toEqual([
    "https://www.3blue1brown.com/",
    "https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF?si=abc",
    "https://www.youtube.com/@3b1bclips",
  ])
  const rendered = await Effect.runPromise(engine.render(source, "feed.json", ""))
  expect(JSON.parse(rendered.body)._everyrss.related).toEqual([
    "spotify/4JH4tybY1zX6e5hjCwU6gF",
    "youtube/@3b1bclips",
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
    const engine = createEngine({ store: memoryStore(), http, plugins: [youtube(), rss()] })
    return (await Effect.runPromise(engine.open("youtube", "@3blue1brown"))).links
  }
  expect(await links(escaped)).toEqual(["https://open.spotify.com/show/4JH4tybY1zX6e5hjCwU6gF"])
  expect(await links(channelPage)).toContain("https://www.youtube.com/@3b1bclips")
})

test("A handle resolves through the Data API when YouTube answers with a captcha", async () => {
  const { http, requests } = fakeHttp((url) => {
    if (url.pathname === "/@3blue1brown") return reply("", 429)
    if (
      url.hostname === "www.googleapis.com" &&
      url.searchParams.get("forHandle") === "@3blue1brown"
    )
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
    return reply(playlist([{ id: "long", day: 1 }]))
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtube({ lists: ["videos"], apiKey: "key" }), rss()],
  })
  const source = await Effect.runPromise(engine.open("youtube", "@3blue1brown"))
  expect(source).toMatchObject({
    key: channelId,
    name: "3Blue1Brown",
    image: "https://yt3.example/high.jpg",
  })
  expect(requests.some((request) => request.includes("key=key"))).toBe(true)
})

test("Without an API key, a captcha on a handle is a rate limit and the Data API is never asked", async () => {
  const { http, requests } = fakeHttp((url) =>
    url.pathname === "/@3blue1brown" ? reply("", 429) : undefined,
  )
  const engine = createEngine({ store: memoryStore(), http, plugins: [youtube(), rss()] })
  const error = await Effect.runPromise(Effect.flip(engine.open("youtube", "@3blue1brown")))
  expect(error).toMatchObject({ _tag: "RateLimited" })
  expect(requests.some((request) => request.includes("googleapis"))).toBe(false)
})

test("A handle the Data API doesn't know is not found", async () => {
  const { http } = fakeHttp((url) => {
    if (url.pathname === "/@nobody") return reply("", 429)
    if (url.hostname === "www.googleapis.com") return reply(JSON.stringify({}))
    return undefined
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtube({ apiKey: "key" }), rss()],
  })
  const error = await Effect.runPromise(Effect.flip(engine.open("youtube", "@nobody")))
  expect(error).toMatchObject({ _tag: "NotFound" })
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
    plugins: [youtube({ lists: ["videos"] }), rss()],
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source).toMatchObject({ name: "3Blue1Brown", image: null, links: [] })
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:long"])
})
