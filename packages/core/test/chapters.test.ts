import { expect, test } from "bun:test"
import { Effect } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { applePodcasts } from "../src/apple.ts"
import { chapters, normalPlayTime, parseChapters, parseNormalPlayTime } from "../src/chapters.ts"
import { createEngine } from "../src/engine.ts"
import { atom, json, markdown, matter, rss } from "../src/formats.ts"
import { Transform } from "../src/index.ts"
import * as Effectful from "../src/effect/index.ts"
import type { Feed, Item } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import { fakeHttp, item, reply } from "./fixtures.ts"

const notes = `Today we talk about feeds.

0:00 Intro
- 1:05 - Why RSS?
(12:34) Feeds & "readers"
Thanks to our sponsor
1:02:03 Outro`

test("Chapters come from lines that start with a timestamp, the way YouTube reads them", () => {
  expect(parseChapters(notes)).toEqual([
    { start: 0, title: "Intro" },
    { start: 65_000, title: "Why RSS?" },
    { start: 754_000, title: 'Feeds & "readers"' },
    { start: 3_723_000, title: "Outro" },
  ])
  expect(parseChapters("00:00 A\n[05:00] B\n10:00: C")).toEqual([
    { start: 0, title: "A" },
    { start: 300_000, title: "B" },
    { start: 600_000, title: "C" },
  ])
  // A list must start at 0:00 and have three; a second list, or one out of order, ends the first.
  expect(parseChapters("0:30 A\n1:00 B\n2:00 C")).toEqual([])
  expect(parseChapters("0:00 A\n1:00 B")).toEqual([])
  expect(
    parseChapters("Earlier at 5:00 we said\n0:00 A\n1:00 B\n2:00 C\n0:00 Again\n9:00 D"),
  ).toEqual([
    { start: 0, title: "A" },
    { start: 60_000, title: "B" },
    { start: 120_000, title: "C" },
  ])
  expect(parseChapters("0:00 A\n1:75 B\n2:00 C\n3:00 D")).toEqual([
    { start: 0, title: "A" },
    { start: 120_000, title: "C" },
    { start: 180_000, title: "D" },
  ])
  expect(parseChapters("")).toEqual([])
})

test("Normal play time round-trips, with milliseconds only when there are any", () => {
  expect(normalPlayTime(0)).toBe("00:00:00")
  expect(normalPlayTime(3_723_000)).toBe("01:02:03")
  expect(normalPlayTime(754_500)).toBe("00:12:34.500")
  expect(parseNormalPlayTime("00:12:34.500")).toBe(754_500)
  expect(parseNormalPlayTime("12:34")).toBe(754_000)
  expect(parseNormalPlayTime("754")).toBe(754_000)
  expect(parseNormalPlayTime("1:02:03.5")).toBe(3_723_500)
  expect(parseNormalPlayTime("12:61")).toBeUndefined()
  expect(parseNormalPlayTime("soon")).toBeUndefined()
})

const withChapters: Item = item("youtube:ch", Date.UTC(2026, 10, 2), {
  title: "Chaptered",
  description: notes,
  metadata: {
    chapters: [
      { start: 0, title: "Intro" },
      { start: 754_500, title: 'Feeds & "readers"' },
      { start: 3_723_000, title: "Outro" },
    ],
  },
})
const linked: Item = item("apple:ep", Date.UTC(2026, 10, 1), {
  metadata: {
    podcastChapters: { url: "https://example.com/chapters.json?a=1&b=2" },
  },
})
const plain: Item = item("youtube:plain", Date.UTC(2026, 10, 1))

const feed = (...items: Item[]): Feed => ({
  title: "Feed",
  description: "Feed",
  link: "https://example.com",
  image: null,
  items,
  sources: [],
  related: [],
  selfUrl: "https://everyrss.com/feed",
  now: Date.UTC(2026, 10, 30),
})

const parser = new XMLParser({ ignoreAttributes: false })

test("RSS and Atom carry chapters as Podlove Simple Chapters, and RSS links chapter files", () => {
  const xml = rss().formats[0].render(feed(withChapters, linked))
  expect(XMLValidator.validate(xml)).toBe(true)
  expect(xml).toContain('xmlns:psc="http://podlove.org/simple-chapters"')
  expect(xml).toContain('xmlns:podcast="https://podcastindex.org/namespace/1.0"')
  const items = parser.parse(xml).rss.channel.item
  expect(items[0]["psc:chapters"]).toEqual({
    "@_version": "1.2",
    "psc:chapter": [
      { "@_start": "00:00:00", "@_title": "Intro" },
      { "@_start": "00:12:34.500", "@_title": 'Feeds & "readers"' },
      { "@_start": "01:02:03", "@_title": "Outro" },
    ],
  })
  expect(items[1]["podcast:chapters"]).toEqual({
    "@_url": "https://example.com/chapters.json?a=1&b=2",
    "@_type": "application/json+chapters",
  })
  expect(matter().formats[0].render(feed(withChapters))).toContain("<psc:chapters")

  const entries = atom().formats[0].render(feed(withChapters, linked))
  expect(XMLValidator.validate(entries)).toBe(true)
  expect(parser.parse(entries).feed.entry[0]["psc:chapters"]["psc:chapter"]).toHaveLength(3)

  // Feeds without chapters don't declare the namespaces.
  const bare = rss().formats[0].render(feed(plain))
  expect(bare).not.toContain("xmlns:psc")
  expect(bare).not.toContain("xmlns:podcast")
})

test("JSON Feed has chapters under _everyrss, and Markdown lists them", () => {
  const document = JSON.parse(json().formats[0].render(feed(withChapters, linked)))
  expect(document.items[0]._everyrss.chapters).toEqual(withChapters.metadata.chapters)
  expect(document.items[1]._everyrss.podcastChapters).toEqual({
    url: "https://example.com/chapters.json?a=1&b=2",
  })
  const text = markdown().formats[0].render(feed(withChapters))
  expect(text).toContain('Chapters:\n\n- 0:00 Intro\n- 12:34 Feeds & "readers"\n- 1:02:03 Outro')
  expect(markdown().formats[0].render(feed(plain))).not.toContain("Chapters:")
})

test("Malformed chapters are left out of every format", () => {
  const broken = item("youtube:broken", 1, {
    metadata: { chapters: [{ start: -1, title: "" }], podcastChapters: { url: "" } },
  })
  const xml = rss().formats[0].render(feed(broken))
  expect(xml).not.toContain("psc:")
  expect(xml).not.toContain("podcast:chapters")
  expect(markdown().formats[0].render(feed(broken))).not.toContain("Chapters:")
})

test("Transform.chapters() reads chapters from descriptions, keeping chapters an item has", async () => {
  expect(Transform.chapters).toBe(Effectful.Transform.chapters)
  const upstream = [
    item("described", 3, { description: notes }),
    item("kept", 2, { description: notes, metadata: { chapters: [{ start: 0, title: "Own" }] } }),
    item("none", 1, { description: "No chapters here" }),
  ]
  const engine = createEngine({
    store: memoryStore(),
    plugins: [
      {
        id: "test",
        providers: [
          {
            id: "test",
            matches: () => true,
            ref: () => undefined,
            url: (ref) => new URL(`https://test.example/${ref}`),
            resolve: () =>
              Effect.succeed({
                key: "one",
                url: "https://test.example/one",
                name: "One",
                image: null,
              }),
            fetch: () => Effect.succeed({ items: upstream }),
          },
        ],
      },
      chapters(),
      rss(),
    ],
  })
  const source = await Effect.runPromise(engine.open("test", "one"))
  const byKey = new Map(source.feed?.map((entry) => [entry.key, entry.metadata.chapters]))
  expect(byKey.get("described")).toHaveLength(4)
  expect(byKey.get("kept")).toEqual([{ start: 0, title: "Own" }])
  expect(byKey.get("none")).toBeUndefined()
})

test("Apple Podcasts episodes keep a linked chapters file and inline Simple Chapters", async () => {
  const podcast = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:psc="http://podlove.org/simple-chapters">
  <channel>
    <title>Show</title>
    <item>
      <title>Linked</title>
      <guid>ep-2</guid>
      <pubDate>Sat, 05 Dec 2026 00:24:00 +0000</pubDate>
      <podcast:chapters url="https://example.com/2.json" type="application/json+chapters" />
    </item>
    <item>
      <title>Inline</title>
      <guid>ep-1</guid>
      <pubDate>Fri, 04 Dec 2026 00:24:00 +0000</pubDate>
      <psc:chapters version="1.2">
        <psc:chapter start="00:00:00" title="Intro" />
        <psc:chapter start="12:34.5" title="Topic &amp; more" />
        <psc:chapter start="later" title="Broken" />
      </psc:chapters>
    </item>
  </channel>
</rss>`
  const { http } = fakeHttp((url) =>
    url.hostname === "itunes.apple.com"
      ? reply(
          JSON.stringify({
            results: [{ collectionId: 1, feedUrl: "https://feeds.example/show.xml" }],
          }),
        )
      : reply(podcast),
  )
  const engine = createEngine({ store: memoryStore(), http, plugins: [applePodcasts(), rss()] })
  const source = await Effect.runPromise(engine.open("apple", "1"))
  expect(source.feed?.map((entry) => entry.metadata)).toEqual([
    { podcastChapters: { url: "https://example.com/2.json", type: "application/json+chapters" } },
    {
      chapters: [
        { start: 0, title: "Intro" },
        { start: 754_500, title: "Topic & more" },
      ],
    },
  ])
})
