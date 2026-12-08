import { expect, test } from "bun:test"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { atom, ical, json, markdown, matter, rss } from "../src/formats.ts"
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
      image: "https://example.com/thumb.jpg",
      metadata: {
        enclosure: { url: "https://example.com/episode.mp3", type: "audio/mpeg", length: 1234 },
      },
    }),
    item("youtube:old", Date.UTC(2026, 10, 1)),
  ],
  related: ["spotify/4JH4tybY1zX6e5hjCwU6gF"],
  selfUrl: "https://everyrss.com/youtube/UC1/rss.xml",
  now: Date.UTC(2026, 10, 30),
}
const renderRss = (input: Feed) => rss().formats[0].render(input)
const parse = (xml: string) => new XMLParser({ ignoreAttributes: false }).parse(xml).rss.channel

test("Build dates follow the newest item even when ?order=oldest puts it last", () => {
  const reversed = { ...feed, items: feed.items.toReversed() }
  expect(parse(renderRss(reversed)).lastBuildDate).toBe("Mon, 02 Nov 2026 00:00:00 GMT")
  expect(atom().formats[0].render(reversed)).toContain(
    "<updated>2026-11-02T00:00:00.000Z</updated>",
  )
})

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
  expect(channel.item[0].enclosure).toEqual({
    "@_url": "https://example.com/episode.mp3",
    "@_type": "audio/mpeg",
    "@_length": "1234",
  })
  expect(channel.item[1].enclosure).toBeUndefined()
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

const calendar = (input: Feed) => ical().formats[0].render(input)
const unfold = (body: string) => body.replaceAll("\r\n ", "")
const lines = (body: string) => unfold(body).split("\r\n")
const withPrefix = (body: string, prefix: string) =>
  lines(body)
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))

test("Every format carries item and feed images where it has a place for them", () => {
  const pictured: Feed = { ...feed, image: "https://example.com/channel.jpg" }
  const channel = parse(renderRss(pictured))
  expect(channel["itunes:image"]).toEqual({ "@_href": "https://example.com/channel.jpg" })
  expect(channel.image.url).toBe("https://example.com/channel.jpg")
  expect(channel.item[0]["itunes:image"]).toEqual({ "@_href": "https://example.com/thumb.jpg" })
  expect(channel.item[0]["media:thumbnail"]).toEqual({ "@_url": "https://example.com/thumb.jpg" })
  expect(channel.item[1]["itunes:image"]).toBeUndefined()
  expect(parse(matter().formats[0].render(pictured)).item[0]["itunes:image"]).toEqual({
    "@_href": "https://example.com/thumb.jpg",
  })
  expect(parse(renderRss(feed))["itunes:image"]).toBeUndefined()

  const text = markdown().formats[0].render(pictured)
  expect(text).toContain("![A & B](<https://example.com/channel.jpg>)")
  // Brackets in the alt text are escaped, and HTML in it stripped like in headings.
  expect(text).toContain("![Ends with \\]\\]> &](<https://example.com/thumb.jpg>)")
  expect(text.match(/!\[/g)).toHaveLength(2)

  const body = calendar(pictured)
  expect(lines(body)).toContain("IMAGE;VALUE=URI;DISPLAY=BADGE:https://example.com/channel.jpg")
  expect(lines(body)).toContain("IMAGE;VALUE=URI;DISPLAY=THUMBNAIL:https://example.com/thumb.jpg")
  expect(lines(calendar(feed)).filter((line) => line.startsWith("IMAGE"))).toHaveLength(1)
})

test("calendar.ics gives every item an event that starts when it published", () => {
  const [format] = ical().formats
  expect(format).toMatchObject({
    file: "calendar.ics",
    contentType: "text/calendar; charset=utf-8",
  })
  const body = calendar(feed)
  expect(body.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true)
  expect(body.endsWith("END:VCALENDAR\r\n")).toBe(true)
  expect(withPrefix(body, "X-WR-CALNAME:")).toEqual(["A & B"])
  expect(withPrefix(body, "UID:")).toEqual(["youtube:new@everyrss", "youtube:old@everyrss"])
  expect(withPrefix(body, "DTSTART:")).toEqual(["20261102T000000Z", "20261101T000000Z"])
  // The newer item lasts its duration; the older has none, so it's an hour long.
  expect(withPrefix(body, "DTEND:")).toEqual(["20261102T010203Z", "20261101T010000Z"])
  expect(withPrefix(body, "DTSTAMP:")).toEqual(["20261102T000000Z", "20261102T000000Z"])
  expect(withPrefix(body, "SUMMARY:")).toEqual(["Ends with ]]> & <b>", "youtube:old"])
  expect(withPrefix(body, "URL:")).toEqual([
    "https://example.com/youtube:new",
    "https://example.com/youtube:old",
  ])
  expect(withPrefix(body, "DESCRIPTION:")).toEqual(["One\\n\\nTwo", ""])
})

test("calendar.ics uses known durations and YouTube's scheduled time, escaping and folding text", () => {
  const long = "é".repeat(120)
  const input: Feed = {
    ...feed,
    items: [
      item("youtube:premiere", Date.UTC(2026, 10, 20), {
        title: `A, B; C \\ D\n${long}`,
        duration: 2 * 3_600_000,
        metadata: { youtube: { scheduledStartTime: Date.UTC(2026, 11, 1, 18, 30) } },
      }),
    ],
  }
  const body = calendar(input)
  for (const line of body.split("\r\n"))
    expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75)
  expect(lines(body)).toContain("DTSTART:20261201T183000Z")
  expect(lines(body)).toContain("DTEND:20261201T203000Z")
  expect(lines(body)).toContain(`SUMMARY:A\\, B\\; C \\\\ D\\n${long}`)
  expect(body).toContain("\r\n ")
})

test("calendar.ics gives a sub-second item a second, since DTEND must follow DTSTART", () => {
  const body = calendar({
    ...feed,
    items: [item("youtube:tiny", Date.UTC(2026, 10, 2), { duration: 500 })],
  })
  expect(withPrefix(body, "DTSTART:")).toEqual(["20261102T000000Z"])
  expect(withPrefix(body, "DTEND:")).toEqual(["20261102T000001Z"])
})

test("calendar.ics keeps URLs as URIs, without TEXT escaping or injected lines", () => {
  const url = "https://example.com/watch?v=1,2;3&list=abc"
  const body = calendar({
    ...feed,
    items: [
      item("youtube:url", Date.UTC(2026, 10, 2), { url }),
      item("youtube:break", Date.UTC(2026, 10, 1), {
        url: "https://example.com/a\r\nInjected: yes",
      }),
    ],
  })
  expect(withPrefix(body, "URL:")).toEqual([url, "https://example.com/aInjected: yes"])
  expect(lines(body).some((line) => line.startsWith("Injected:"))).toBe(false)
})

const renderAtom = (input: Feed) => atom().formats[0].render(input)
const parseAtom = (xml: string) =>
  new XMLParser({
    ignoreAttributes: false,
    isArray: (_name, path) => path === "feed.entry",
  }).parse(xml).feed

test("Atom is valid, with feed ids and self links, and enclosures for audio", () => {
  const xml = renderAtom(feed)
  expect(XMLValidator.validate(xml)).toBe(true)
  const document = parseAtom(xml)
  expect(atom().formats[0]).toMatchObject({
    file: "atom.xml",
    contentType: "application/atom+xml; charset=utf-8",
  })
  expect(document).toMatchObject({
    id: feed.selfUrl,
    title: "A & B",
    subtitle: feed.description,
    updated: "2026-11-02T00:00:00.000Z",
    author: { name: "A & B" },
  })
  expect(document.link).toEqual([
    { "@_rel": "self", "@_type": "application/atom+xml", "@_href": feed.selfUrl },
    { "@_rel": "alternate", "@_type": "text/html", "@_href": feed.link },
  ])
  const [newest, oldest] = document.entry
  expect(newest).toMatchObject({
    id: "https://example.com/youtube:new",
    title: "Ends with ]]> & <b>",
    published: "2026-11-02T00:00:00.000Z",
    updated: "2026-11-02T00:00:00.000Z",
    summary: { "@_type": "html", "#text": "One" },
    content: { "@_type": "html", "#text": "One<br><br>Two" },
    author: { name: "Author" },
    "media:thumbnail": { "@_url": "https://example.com/thumb.jpg" },
  })
  expect(newest.link).toEqual([
    { "@_rel": "alternate", "@_type": "text/html", "@_href": "https://example.com/youtube:new" },
    {
      "@_rel": "enclosure",
      "@_type": "audio/mpeg",
      "@_href": "https://example.com/episode.mp3",
      "@_length": "1234",
    },
  ])
  expect(oldest.link["@_rel"]).toBe("alternate")
})

test("Atom caps its items and dates an empty feed by a fixed time, never by now", () => {
  const empty = parseAtom(renderAtom({ ...feed, items: [] }))
  expect(empty.updated).toBe("1970-01-01T00:00:00.000Z")
  expect(empty.entry).toBeUndefined()
  expect(parseAtom(atom({ limit: 1 }).formats[0].render(feed)).entry).toHaveLength(1)
})

test("Atom renders the same bytes at any time, so conditional requests get 304s", () => {
  const later = { ...feed, now: feed.now + 86_400_000 }
  expect(renderAtom(later)).toBe(renderAtom(feed))
  expect(renderAtom({ ...later, items: [] })).toBe(renderAtom({ ...feed, items: [] }))
})

test("Atom removes characters XML forbids and ignores malformed enclosures", () => {
  const xml = renderAtom({
    ...feed,
    items: [
      item("youtube:bad", Date.UTC(2026, 10, 3), {
        description: "Bell \u0007 chi\uFFFEme",
        metadata: { enclosure: { url: 42 } },
      }),
    ],
  })
  expect(xml.includes("\u0007") || xml.includes("\uFFFE")).toBe(false)
  expect(XMLValidator.validate(xml)).toBe(true)
  const [entry] = parseAtom(xml).entry
  expect(entry.content["#text"]).toBe("Bell  chime")
  expect(entry.link["@_rel"]).toBe("alternate")
})

test("RSS and Atom read enclosure lengths given as numbers or digits, and drop others", () => {
  const withLength = (key: string, length: unknown) =>
    item(key, Date.UTC(2026, 10, 3), {
      metadata: { enclosure: { url: `https://example.com/${key}.mp3`, length } as never },
    })
  const input = {
    ...feed,
    items: [
      withLength("digits", " 5678 "),
      withLength("words", "about 5 MB"),
      withLength("negative", -1),
    ],
  }
  const items = parse(renderRss(input)).item
  expect(items.map((entry: { enclosure: Record<string, string> }) => entry.enclosure)).toEqual([
    { "@_url": "https://example.com/digits.mp3", "@_length": "5678" },
    { "@_url": "https://example.com/words.mp3" },
    { "@_url": "https://example.com/negative.mp3" },
  ])
  const entries = parseAtom(renderAtom(input)).entry
  expect(entries.map((entry: { link: Record<string, string>[] }) => entry.link[1])).toEqual([
    {
      "@_rel": "enclosure",
      "@_type": "audio/mpeg",
      "@_href": "https://example.com/digits.mp3",
      "@_length": "5678",
    },
    { "@_rel": "enclosure", "@_type": "audio/mpeg", "@_href": "https://example.com/words.mp3" },
    { "@_rel": "enclosure", "@_type": "audio/mpeg", "@_href": "https://example.com/negative.mp3" },
  ])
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
