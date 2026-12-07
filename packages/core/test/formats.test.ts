import { expect, test } from "bun:test"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import { ical, json, matter, rss } from "../src/formats.ts"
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

const calendar = (input: Feed) => ical().formats[0].render(input)
const unfold = (body: string) => body.replaceAll("\r\n ", "")
const lines = (body: string) => unfold(body).split("\r\n")
const withPrefix = (body: string, prefix: string) =>
  lines(body)
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))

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
  // No duration, so an hour long.
  expect(withPrefix(body, "DTEND:")).toEqual(["20261102T010000Z", "20261101T010000Z"])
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
