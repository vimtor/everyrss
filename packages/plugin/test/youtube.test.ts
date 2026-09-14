import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { PluginContext, Source } from "@feedbrew/core"
import { parseYouTube, hideShorts, youtubeAPI, youtubeRSS } from "../src/youtube.ts"
import { renderRss } from "../src/rss.ts"
import { XMLValidator } from "fast-xml-parser"

const source: Source = {
  id: "fixture",
  provider: "youtube",
  upstreamKey: "UCHnyfMqiRRG1u-2MsSQLbXA",
  url: "https://www.youtube.com/channel/UCHnyfMqiRRG1u-2MsSQLbXA",
  name: "Example",
  createdAt: 0,
  updatedAt: 0,
}

const fixture = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
<title>Example</title>
<entry><yt:videoId>short</yt:videoId><title>Short &amp; sweet</title><link rel="alternate" href="https://www.youtube.com/shorts/short"/><published>2026-09-01T12:00:00Z</published><updated>2026-09-01T12:00:00Z</updated><author><name>Example</name></author><media:group><media:description>Short</media:description></media:group></entry>
<entry><yt:videoId>video</yt:videoId><title>Long &amp; useful</title><link rel="alternate" href="https://www.youtube.com/watch?v=video"/><published>2026-08-31T12:00:00Z</published><updated>2026-09-01T12:00:00Z</updated><author><name>Example</name></author><media:group><media:description><![CDATA[<script>bad</script> & text]]></media:description><media:thumbnail url="https://i.ytimg.com/vi/video/hqdefault.jpg"/></media:group></entry>
</feed>`

test("parses namespaces and entities, classifies Shorts, renders escaped valid RSS", async () => {
  const items = (await Effect.runPromise(parseYouTube(fixture, source))).map((item, index) => ({
    ...item,
    id: `item${index + 1}`,
  }))
  expect(items).toHaveLength(2)
  expect(items[1]?.title).toBe("Long & useful")
  const step = hideShorts().transforms[0]!
  const retained = await Effect.runPromise(
    Effect.forEach(items, (item) =>
      step.apply(item, source, {
        now: Effect.succeed(0),
        http: { get: () => Effect.die("Unexpected HTTP") },
      }),
    ),
  )
  expect(retained[0]).toBeNull()
  const rss = renderRss(
    {
      id: "example",
      title: "A & B",
      description: "Description",
      link: source.url,
      items: retained.filter((item) => item !== null),
    },
    "https://feedbrew.test/f/example/rss.xml?limit=10&api_key=test",
  )
  expect(XMLValidator.validate(rss)).toBe(true)
  expect(rss).toContain("<![CDATA[A & B]]>")
  expect(rss).toContain("&lt;script&gt;")
  expect(rss).not.toContain("<script>")
  expect(rss).toContain('<guid isPermaLink="false">https://www.youtube.com/watch?v=video</guid>')
})

test("empty upstream feeds produce valid empty RSS; malformed XML fails", async () => {
  const items = await Effect.runPromise(
    parseYouTube('<feed xmlns="http://www.w3.org/2005/Atom"><title>Empty</title></feed>', source),
  )
  expect(items).toEqual([])
  const rss = renderRss(
    { id: "empty", title: "Empty", description: "", link: source.url, items: [] },
    "https://feedbrew.test/f/empty/rss.xml",
  )
  expect(XMLValidator.validate(rss)).toBe(true)
  expect(rss).not.toContain("Invalid Date")
  await expect(Effect.runPromise(parseYouTube("<feed>", source))).rejects.toThrow("invalid XML")
})

test("YouTube RSS retrieves artwork without filtering and refreshes it on an upstream 304", async () => {
  const backend = youtubeRSS().sources[0].backends[0]
  let conditional = false
  let image = "https://yt3.googleusercontent.com/first"
  const context: PluginContext = {
    now: Effect.succeed(0),
    http: {
      get: (url, headers) => {
        if (url === source.url)
          return Effect.succeed({
            status: 200,
            headers: {},
            text: `<meta property="og:image" content="${image}">`,
          })
        expect(url).toBe(
          `https://www.youtube.com/feeds/videos.xml?channel_id=${source.upstreamKey}`,
        )
        expect(headers?.["if-none-match"]).toBe(conditional ? "rss-etag" : undefined)
        return Effect.succeed({
          status: conditional ? 304 : 200,
          headers: { etag: "rss-etag", "cache-control": "max-age=900" },
          text: conditional ? "" : fixture,
        })
      },
    },
  }
  const first = await Effect.runPromise(
    backend.fetch(source, { etag: undefined, lastModified: undefined }, context),
  )
  expect(first.items).toHaveLength(2)
  expect(first.items?.[0]?.url).toContain("/shorts/")
  expect(first.image).toEqual({ url: image })
  expect(first.freshFor).toBe(900_000)
  conditional = true
  image = "https://yt3.googleusercontent.com/second"
  const revalidated = await Effect.runPromise(
    backend.fetch(source, { etag: first.etag, lastModified: undefined }, context),
  )
  expect(revalidated.items).toBeNull()
  expect(revalidated.image).toEqual({ url: image })
})

test("YouTube API validates channel identity and artwork before publishing content", async () => {
  const backend = youtubeAPI({ apiKey: "secret" }).sources[0].backends[0]
  let id = source.upstreamKey
  let image = "http://invalid.example/logo"
  const context: PluginContext = {
    now: Effect.succeed(0),
    http: {
      get: (value) => {
        const url = new URL(value)
        expect(url.pathname).toBe("/youtube/v3/channels")
        return Effect.succeed({
          status: 200,
          headers: {},
          text: JSON.stringify({
            items: [
              {
                id,
                snippet: { title: source.name, thumbnails: { high: { url: image } } },
                contentDetails: { relatedPlaylists: { uploads: "uploads" } },
              },
            ],
          }),
        })
      },
    },
  }
  const state = { etag: undefined, lastModified: undefined }
  await expect(Effect.runPromise(backend.fetch(source, state, context))).rejects.toThrow(
    "invalid channel data",
  )
  id = "UCz3uWH8eKehCIysjIbkdAeg"
  image = "https://yt3.googleusercontent.com/logo"
  await expect(Effect.runPromise(backend.fetch(source, state, context))).rejects.toThrow(
    "different channel",
  )
})
