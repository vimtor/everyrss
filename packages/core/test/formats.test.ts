import { expect, test } from "bun:test"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { atom, json, matter, rss } from "../src/formats.ts"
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

test("RSS is valid, escapes upstream text and only changes its build date with new items", () => {
  const xml = renderRss(feed)
  expect(XMLValidator.validate(xml)).toBe(true)
  const channel = parse(xml)
  expect(channel.title).toBe("A & B")
  expect(channel.item[0].title).toBe("Ends with ]]&gt; & <b>")
  expect(channel.item[0].description).toBe("One<br><br>Two")
  expect(channel.lastBuildDate).toBe("Mon, 02 Nov 2026 00:00:00 GMT")
  expect(channel.item.map((entry: { guid: { "#text": string } }) => entry.guid["#text"])).toEqual([
    "https://example.com/youtube:new",
    "https://example.com/youtube:old",
  ])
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

test("Atom caps its items and dates an empty feed by now", () => {
  const capped = parseAtom(renderAtom({ ...feed, items: feed.items.slice(0, 0) }))
  expect(capped.updated).toBe("2026-11-30T00:00:00.000Z")
  expect(capped.entry).toBeUndefined()
  expect(parseAtom(atom({ limit: 1 }).formats[0].render(feed)).entry).toHaveLength(1)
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
        _everyrss: { kind: "video", duration: null },
      },
      { id: "youtube:old" },
    ],
  })
})
