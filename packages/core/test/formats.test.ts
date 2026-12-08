import { expect, test } from "bun:test"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { json, markdown, matter, rss } from "../src/formats.ts"
import type { Feed } from "../src/schema.ts"
import { item } from "./fixtures.ts"

const feed: Feed = {
  title: "A & B",
  description: "A & B on YouTube, via everyrss",
  link: "https://www.youtube.com/channel/UC1",
  image: null,
  sources: [
    {
      id: "youtube:UC1",
      provider: "youtube",
      key: "UC1",
      url: "https://www.youtube.com/channel/UC1",
      name: "A & B",
      image: null,
      links: [],
    },
  ],
  items: [
    item("youtube:new", Date.UTC(2026, 10, 2), {
      title: "Ends with ]]> & <b>",
      description: "One\n\nTwo",
      duration: 3_723_000,
    }),
    item("youtube:old", Date.UTC(2026, 10, 1)),
  ],
  related: ["spotify/4JH4tybY1zX6e5hjCwU6gF"],
  selfUrl: "https://everyrss.com/youtube/UC1/rss.xml",
  now: Date.UTC(2026, 10, 30),
}
const renderRss = (input: Feed) => rss().formats[0].render(input)
const parse = (xml: string) => new XMLParser({ ignoreAttributes: false }).parse(xml).rss.channel

test("RSS is valid, escapes upstream text and only changes its build date with new items", () => {
  const xml = renderRss(feed)
  expect(XMLValidator.validate(xml)).toBe(true)
  const channel = parse(xml)
  expect(channel.title).toBe("A & B")
  expect(channel.item[0].title).toBe("Ends with ]]&gt; & <b>")
  expect(channel.item[0].description).toBe("One<br><br>Two")
  expect(channel.lastBuildDate).toBe("Mon, 02 Nov 2026 00:00:00 GMT")
  expect(xml).toContain('xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"')
  expect(channel.item[0]["itunes:duration"]).toBe("1:02:03")
  expect(channel.item[1]["itunes:duration"]).toBeUndefined()
  expect(channel.item.map((entry: { guid: { "#text": string } }) => entry.guid["#text"])).toEqual([
    "https://example.com/youtube:new",
    "https://example.com/youtube:old",
  ])
})

test("RSS leaves out a duration it can't read", () => {
  const xml = renderRss({
    ...feed,
    items: [item("no-duration", Date.UTC(2026, 10, 3), { duration: Number.NaN })],
  })
  expect(XMLValidator.validate(xml)).toBe(true)
  expect(xml).not.toContain("NaN")
})

test("matter.xml dates every build now, so Matter notices new items", () => {
  const [format] = matter().formats
  const channel = parse(format.render(feed))
  expect(format.file).toBe("matter.xml")
  expect(format.live).toBe(true)
  expect(channel.lastBuildDate).toBe("Mon, 30 Nov 2026 00:00:00 GMT")
  expect(channel.item[0].description).toBe("One")
  expect(rss().formats[0].file).toBe("rss.xml")
})

test("JSON Feed carries items with their kind and duration", () => {
  const document = JSON.parse(json().formats[0].render(feed))
  expect(document).toMatchObject({
    version: "https://jsonfeed.org/version/1.1",
    title: "A & B",
    feed_url: feed.selfUrl,
    _everyrss: { related: ["spotify/4JH4tybY1zX6e5hjCwU6gF"] },
    items: [
      {
        id: "youtube:new",
        date_published: "2026-11-02T00:00:00.000Z",
        _everyrss: { kind: "video", duration: 3_723_000 },
      },
      { id: "youtube:old", _everyrss: { duration: null } },
    ],
  })
})

test("feed.md is compact Markdown for LLMs, with HTML stripped", () => {
  const [format] = markdown().formats
  expect([format.file, format.contentType]).toEqual(["feed.md", "text/markdown; charset=utf-8"])
  const input: Feed = {
    ...feed,
    items: [
      item("youtube:new", Date.UTC(2026, 10, 2), {
        title: "Ends with ]]> & [b]",
        description: '<p>One &amp; <b>two</b>.</p><p>See <a href="https://x">more</a>.</p>',
        duration: 3_723_000,
      }),
      item("youtube:old", Date.UTC(2026, 10, 1), { description: "First<br>second" }),
    ],
  }
  expect(format.render(input)).toBe(`# A & B

<https://www.youtube.com/channel/UC1> · A & B on YouTube, via everyrss

## Ends with ]]> & [b]

2026-11-02 · <https://example.com/youtube:new> · 1h 2m 3s

One & two.

See more.

## youtube:old

2026-11-01 · <https://example.com/youtube:old>

First second
`)
})

test("Markdown respects the limit option", () => {
  const [format] = markdown({ limit: 1 }).formats
  const rendered = format.render(feed)
  expect(rendered).toContain("## Ends with")
  expect(rendered).not.toContain("## youtube:old")
})

test("feed.md decodes entities and keeps text that only looks like markup", () => {
  const [format] = markdown().formats
  const rendered = format.render({
    ...feed,
    items: [
      item("youtube:new", Date.UTC(2026, 10, 2), {
        description: "It&#8217;s 2 < 3 &amp; 5 > 4, not &#60;b&#62;.",
      }),
    ],
  })
  expect(rendered).toContain("It\u2019s 2 < 3 & 5 > 4, not <b>.")
})

test("feed.md leaves no dangling separators when the feed has no description", () => {
  const [format] = markdown().formats
  expect(format.render({ ...feed, description: "", items: [] })).toBe(
    "# A & B\n\n<https://www.youtube.com/channel/UC1>\n",
  )
})
