import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { Source } from "@feedbrew/core"
import { parseYouTube, hideShorts } from "../src/youtube.ts"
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
