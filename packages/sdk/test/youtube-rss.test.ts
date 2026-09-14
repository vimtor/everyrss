import { expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { FeedDocument, Http, UpstreamError, UrlInfo } from "@feedbrew/core"
import { apiKey } from "@feedbrew/auth/api-key"
import { hideLiveStreams, hideShorts, youtubeAPI, youtubeRSS } from "@feedbrew/plugin/youtube"
import { fallback } from "@feedbrew/plugin/fallback"
import { rss } from "@feedbrew/plugin/rss"
import { json } from "@feedbrew/plugin/json"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"

test("YouTube RSS compatibility applies before limits and branding survives cached JSON reads", async () => {
  const channel = "UCHnyfMqiRRG1u-2MsSQLbXA"
  const canonical = `https://www.youtube.com/channel/${channel}`
  let logoRequests = 0
  let available = false
  const entry = (id: string, path: string, day: number) => `<entry>
    <yt:videoId>${id}</yt:videoId><title>${id}</title><link rel="alternate" href="https://www.youtube.com/${path}"/>
    <published>2026-09-0${day}T12:00:00Z</published><updated>2026-09-07T12:00:00Z</updated>
    <author><name>Example</name></author><media:group><media:description>Video</media:description>
    <media:thumbnail url="https://i.ytimg.com/vi/${id}/hqdefault.jpg"/></media:group>
  </entry>`
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
    <title>Example</title>${entry("older", "watch?v=older", 1)}${entry("short", "shorts/short", 7)}${entry("newest", "watch?v=newest", 6)}
  </feed>`
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "secret" }),
    http: Layer.succeed(Http, {
      get: (url) => {
        if (url === canonical) {
          logoRequests++
          return Effect.succeed({
            status: available ? 200 : 503,
            headers: {},
            text: '<meta property="og:image" content="https://yt3.googleusercontent.com/logo">',
          })
        }
        if (url === `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`)
          return Effect.succeed({ status: 200, headers: {}, text: atom })
        return Effect.fail(new UpstreamError({ message: "Unexpected request" }))
      },
    }),
    plugins: [youtubeRSS(), hideShorts(), hideLiveStreams(), rss(), json()],
  })
  try {
    const registered = await feed.handler(
      new Request("https://feedbrew.test/api/urls", {
        method: "POST",
        headers: { authorization: "Bearer secret", "content-type": "application/json" },
        body: JSON.stringify({ url: canonical }),
      }),
    )
    const source = Schema.decodeUnknownSync(UrlInfo)(await registered.json())
    const path = `https://feedbrew.test/f/${source.id}/rss.xml?limit=100`
    expect((await feed.handler(new Request(path))).status).toBe(502)
    available = true
    const response = await feed.handler(new Request(path))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8")
    const body = await response.text()
    expect(body.match(/<item>/g)).toHaveLength(2)
    expect(body).toContain("<title><![CDATA[Example]]></title>")
    expect(body).toContain("<image><url>https://yt3.googleusercontent.com/logo</url>")
    expect(body).toContain("<link>https://www.youtube.com/watch?v=newest</link>")
    expect(body).toContain(
      '<guid isPermaLink="false">https://www.youtube.com/watch?v=newest</guid>',
    )
    expect(body).not.toContain("<content:encoded>")
    expect(body).not.toContain("<dc:creator>")
    expect(body).not.toContain("<media:thumbnail")
    expect(body).not.toContain("/shorts/")
    const jsonResponse = await feed.handler(
      new Request(`https://feedbrew.test/f/${source.id}/feed.json`),
    )
    const document = Schema.decodeUnknownSync(FeedDocument)(await jsonResponse.json())
    expect(document.image).toEqual({ url: "https://yt3.googleusercontent.com/logo" })
    expect(document.items.map((item) => item.title)).toEqual(["newest", "older"])
    expect(document.items.every((item) => item.duration === null)).toBe(true)
    expect(logoRequests).toBe(2)
    const conditional = await feed.handler(
      new Request(path, { headers: { "if-none-match": response.headers.get("etag")! } }),
    )
    expect(conditional.status).toBe(304)
    expect(logoRequests).toBe(2)
  } finally {
    await feed.dispose()
  }
})

test("YouTube API fallback supplies channel artwork for an empty feed without a branding plugin", async () => {
  const channel = "UCHnyfMqiRRG1u-2MsSQLbXA"
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "secret" }),
    http: Layer.succeed(Http, {
      get: (value) => {
        const url = new URL(value)
        if (url.pathname === "/feeds/videos.xml")
          return Effect.succeed({ status: 503, headers: {}, text: "Unavailable" })
        if (url.origin === "https://www.googleapis.com" && url.pathname === "/youtube/v3/channels")
          return Effect.succeed({
            status: 200,
            headers: {},
            text: JSON.stringify({
              items: [
                {
                  id: channel,
                  snippet: {
                    title: "Example",
                    thumbnails: { high: { url: "https://yt3.googleusercontent.com/api-logo" } },
                  },
                  contentDetails: { relatedPlaylists: { uploads: "uploads" } },
                },
              ],
            }),
          })
        if (
          url.origin === "https://www.googleapis.com" &&
          url.pathname === "/youtube/v3/playlistItems"
        )
          return Effect.succeed({ status: 200, headers: {}, text: JSON.stringify({ items: [] }) })
        return Effect.die(`Unexpected request: ${url.pathname}`)
      },
    }),
    plugins: [fallback([youtubeRSS(), youtubeAPI({ apiKey: "secret" })]), json(), rss()],
  })
  try {
    const principal = { subject: "admin", role: "admin" } as const
    const source = await feed.api.createUrl(principal, {
      url: `https://www.youtube.com/channel/${channel}`,
    })
    const response = await feed.handler(
      new Request(`https://feedbrew.test/f/${source.id}/feed.json`),
    )
    expect(response.status).toBe(200)
    const document = Schema.decodeUnknownSync(FeedDocument)(await response.json())
    expect(document.title).toBe("Example")
    expect(document.items).toEqual([])
    expect(document.image).toEqual({ url: "https://yt3.googleusercontent.com/api-logo" })
  } finally {
    await feed.dispose()
  }
})
