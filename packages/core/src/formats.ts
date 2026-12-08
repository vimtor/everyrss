import { DateTime, Schema } from "effect"
import { XMLBuilder } from "fast-xml-parser"
import { htmlToText } from "./html.ts"
import { normalPlayTime } from "./chapters.ts"
import { definePlugin } from "./plugin-core.ts"
import type { Format } from "./plugin-core.ts"
import { toChapters, toChaptersFile, toEnclosure } from "./schema.ts"
import type { Feed, Item } from "./schema.ts"

const builder = new XMLBuilder({
  ignoreAttributes: false,
  cdataPropName: "#cdata",
  suppressEmptyNode: true,
})

// oxlint-disable-next-line no-control-regex -- XML 1.0 forbids these characters.
const illegal = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
const text = (value: string) => value.replace(/[\uD800-\uDFFF]/gu, "\uFFFD").replace(illegal, "")
const cdata = (value: string) => ({ "#cdata": text(value).replaceAll("]]>", "]]&gt;") })
const date = (value: number) => DateTime.toDateUtc(DateTime.makeUnsafe(value)).toUTCString()
const html = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>")

const summary = (value: string) =>
  value
    .split(/\r?\n\s*\r?\n/)[0]
    ?.trim()
    .slice(0, 500) ?? ""

/** The newest item's date, wherever `?order=` put it, or undefined for an empty feed. */
const latest = (feed: Feed) =>
  feed.items.length === 0
    ? undefined
    : feed.items.reduce((newest, item) => Math.max(newest, item.publishedAt), -Infinity)

/** Providers say "unknown" with null, but a plugin that leaves the field out must not print NaN. */
const knownDuration = (duration: Item["duration"]): duration is number =>
  typeof duration === "number" && Number.isFinite(duration)

/** `H:MM:SS` or `M:SS`, the way podcast apps read `itunes:duration`. */
const clock = (milliseconds: number) => {
  const total = Math.round(milliseconds / 1000)
  const minutes = Math.floor((total % 3_600) / 60)
  const pad = (value: number) => String(value).padStart(2, "0")
  return total >= 3_600
    ? `${Math.floor(total / 3_600)}:${pad(minutes)}:${pad(total % 60)}`
    : `${minutes}:${pad(total % 60)}`
}

export interface FormatOptions {
  /** Most items to include, from the start of the feed: the newest unless `?order=oldest`. Default: all the feed has. */
  readonly limit?: number
}

interface RssOptions {
  /** Defaults to the newest item's date, so it only changes with new content. */
  readonly buildDate?: number
  /** Only the first paragraph of each description, up to 500 characters. */
  readonly summary?: boolean
}

/** An audio enclosure a provider stores under `item.metadata.enclosure`. */
const enclosure = (item: Item) => toEnclosure(item.metadata.enclosure)

const chaptersOf = (item: Item) => toChapters(item.metadata.chapters)
const chaptersFileOf = (item: Item) => toChaptersFile(item.metadata.podcastChapters)

/** Chapters as Podlove Simple Chapters, which podcast apps read in RSS and Atom. */
const simpleChapters = (item: Item) => {
  const chapters = chaptersOf(item)
  return chapters.length === 0
    ? undefined
    : {
        "@_version": "1.2",
        "psc:chapter": chapters.map((chapter) => ({
          "@_start": normalPlayTime(chapter.start),
          "@_title": text(chapter.title),
        })),
      }
}

/** Namespaces only the feeds that use them declare, so other feeds stay as they were. */
const chapterNamespaces = (feed: Feed, options: { readonly files: boolean }) => ({
  ...(feed.items.some((item) => chaptersOf(item).length > 0)
    ? { "@_xmlns:psc": "http://podlove.org/simple-chapters" }
    : {}),
  ...(options.files && feed.items.some((item) => chaptersFileOf(item) !== undefined)
    ? { "@_xmlns:podcast": "https://podcastindex.org/namespace/1.0" }
    : {}),
})

function rssItem(item: Item, options: RssOptions) {
  const audio = enclosure(item)
  const file = chaptersFileOf(item)
  return {
    title: cdata(item.title),
    link: text(item.url),
    guid: { "@_isPermaLink": "false", "#text": text(item.url) },
    pubDate: date(item.publishedAt),
    description: cdata(html(options.summary ? summary(item.description) : item.description)),
    "media:thumbnail": item.image === null ? undefined : { "@_url": text(item.image) },
    // Podcast apps read an episode's artwork from here, not from media:thumbnail.
    "itunes:image": item.image === null ? undefined : { "@_href": text(item.image) },
    "itunes:duration": knownDuration(item.duration) ? clock(item.duration) : undefined,
    enclosure:
      audio === undefined
        ? undefined
        : {
            "@_url": text(audio.url),
            ...(audio.type === undefined ? {} : { "@_type": text(audio.type) }),
            ...(audio.length === undefined ? {} : { "@_length": text(String(audio.length)) }),
          },
    "psc:chapters": simpleChapters(item),
    "podcast:chapters":
      file === undefined
        ? undefined
        : { "@_url": text(file.url), "@_type": text(file.type ?? "application/json+chapters") },
  }
}

function renderRss(feed: Feed, options: RssOptions = {}) {
  const buildDate = options.buildDate ?? latest(feed) ?? 0
  const link = text(feed.link)
  return builder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    rss: {
      "@_version": "2.0",
      "@_xmlns:atom": "http://www.w3.org/2005/Atom",
      "@_xmlns:itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd",
      "@_xmlns:media": "http://search.yahoo.com/mrss/",
      ...chapterNamespaces(feed, { files: true }),
      channel: {
        title: cdata(feed.title),
        link,
        description: cdata(feed.description),
        image:
          feed.image === null
            ? undefined
            : { url: text(feed.image), title: text(feed.title), link },
        "itunes:image": feed.image === null ? undefined : { "@_href": text(feed.image) },
        generator: "everyrss",
        lastBuildDate: date(buildDate),
        "atom:link": {
          "@_href": text(feed.selfUrl),
          "@_rel": "self",
          "@_type": "application/rss+xml",
        },
        item: feed.items.map((item) => rssItem(item, options)),
      },
    },
  })
}

const capped = (feed: Feed, options: FormatOptions): Feed =>
  options.limit === undefined ? feed : { ...feed, items: feed.items.slice(0, options.limit) }

/** RSS 2.0 at `rss.xml`, the default format. */
export const rss = (options: FormatOptions = {}) =>
  definePlugin({
    id: "rss",
    formats: [
      {
        file: "rss.xml",
        contentType: "application/xml; charset=utf-8",
        render: (feed) => renderRss(capped(feed, options)),
      } satisfies Format,
    ],
  })

/** RSS for Matter at `matter.xml`, which only picks up new items when the build date moves. */
export const matter = (options: FormatOptions = {}) =>
  definePlugin({
    id: "matter",
    formats: [
      {
        file: "matter.xml",
        contentType: "application/xml; charset=utf-8",
        live: true,
        render: (feed) => renderRss(capped(feed, options), { buildDate: feed.now, summary: true }),
      } satisfies Format,
    ],
  })

const jsonItem = (item: Item) => {
  const entry = {
    id: item.key,
    url: item.url,
    title: item.title,
    content_text: item.description,
    date_published: DateTime.formatIso(DateTime.makeUnsafe(item.publishedAt)),
    authors: [{ name: item.author }],
    _everyrss: { kind: item.kind, duration: item.duration, ...item.metadata },
  }
  return item.image === null ? entry : { ...entry, image: item.image }
}

function jsonFeed(feed: Feed) {
  const document = {
    version: "https://jsonfeed.org/version/1.1",
    title: feed.title,
    home_page_url: feed.link,
    feed_url: feed.selfUrl,
    description: feed.description,
    items: feed.items.map(jsonItem),
  }
  const withIcon = feed.image === null ? document : { ...document, icon: feed.image }
  return feed.related.length === 0
    ? withIcon
    : { ...withIcon, _everyrss: { related: feed.related } }
}

/** JSON Feed 1.1, with everyrss fields under `_everyrss`. */
export const json = (options: FormatOptions = {}) =>
  definePlugin({
    id: "json",
    formats: [
      {
        file: "feed.json",
        contentType: "application/feed+json; charset=utf-8",
        render: (feed) => JSON.stringify(jsonFeed(capped(feed, options))),
      },
    ],
  })

/** Plain text from a description that may hold HTML, with paragraphs kept. */
const plain = (value: string) =>
  htmlToText(value)
    .split("\n\n")
    .map((paragraph) => paragraph.replace(/\s+/g, " "))
    .join("\n\n")

/** One line of text, for headings and headings' metadata. */
const inline = (value: string) => htmlToText(value).replace(/\s+/g, " ")

const day = (value: number) => DateTime.formatIso(DateTime.makeUnsafe(value)).slice(0, 10)

const duration = (value: number) => {
  const seconds = Math.round(value / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  return (
    [hours > 0 ? `${hours}h` : "", minutes > 0 ? `${minutes}m` : "", rest > 0 ? `${rest}s` : ""]
      .filter((part) => part !== "")
      .join(" ") || "0s"
  )
}

const autolink = (value: string) =>
  `<${value.replace(/[\s<>]/g, (char) => encodeURIComponent(char))}>`

const picture = (url: string | null, alt: string) =>
  url === null ? "" : `![${alt.replace(/[[\]\\]/g, "\\$&")}](${autolink(url)})`

const chapterList = (item: Item) =>
  chaptersOf(item)
    // A chapter starts within its first second, so its start rounds down.
    .map(
      (chapter) => `- ${clock(Math.floor(chapter.start / 1000) * 1000)} ${inline(chapter.title)}`,
    )
    .join("\n")

function markdownItem(item: Item) {
  const meta = [day(item.publishedAt), autolink(item.url)]
  if (knownDuration(item.duration)) meta.push(duration(item.duration))
  const title = inline(item.title)
  const chapters = chapterList(item)
  return [
    title === "" ? "" : `## ${title}`,
    meta.join(" · "),
    picture(item.image, title),
    chapters === "" ? "" : `Chapters:\n\n${chapters}`,
    plain(item.description),
  ]
    .filter((block) => block !== "")
    .join("\n\n")
}

function renderMarkdown(feed: Feed) {
  const title = inline(feed.title)
  const about = [feed.link === "" ? "" : autolink(feed.link), inline(feed.description)]
    .filter((part) => part !== "")
    .join(" · ")
  const header = [title === "" ? "" : `# ${title}`, about, picture(feed.image, title)]
  const blocks = [...header, ...feed.items.map(markdownItem)].filter((block) => block !== "")
  return blocks.length === 0 ? "" : `${blocks.join("\n\n")}\n`
}

/** Markdown at `feed.md`, for LLMs and agents: plain text items, HTML stripped. */
export const markdown = (options: FormatOptions = {}) =>
  definePlugin({
    id: "markdown",
    formats: [
      {
        file: "feed.md",
        contentType: "text/markdown; charset=utf-8",
        render: (feed) => renderMarkdown(capped(feed, options)),
      },
    ],
  })

const utf8 = new TextEncoder()

// RFC 5545 TEXT: backslash, semicolon, comma and line breaks escaped.
const escapeText = (value: string) =>
  text(value)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n")

// URL is a URI value, so it takes no TEXT escaping: clients would keep the backslashes.
const uri = (value: string) => text(value).replace(/[\t\r\n]/g, "")

/** Folds a content line at 75 octets, continuing on later lines after one space, never mid-character. */
const fold = (line: string) => {
  const parts: string[] = []
  let current = ""
  let octets = 0
  for (const char of line) {
    const size = utf8.encode(char).length
    // Continuation lines spend one of their 75 octets on the leading space.
    if (octets + size > (parts.length === 0 ? 75 : 74)) {
      parts.push(current)
      current = ""
      octets = 0
    }
    current += char
    octets += size
  }
  return [...parts, current].join("\r\n ")
}

const icsDate = (value: number) =>
  DateTime.toDateUtc(DateTime.makeUnsafe(value))
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")

const Scheduled = Schema.Struct({ youtube: Schema.Struct({ scheduledStartTime: Schema.Finite }) })

/** YouTube knows when an upcoming stream or premiere starts; elsewhere the item starts when it was published. */
const startAt = (item: Item) => {
  const scheduled = Schema.decodeUnknownOption(Scheduled)(item.metadata)
  return scheduled._tag === "Some" ? scheduled.value.youtube.scheduledStartTime : item.publishedAt
}

const hour = 3_600_000
const second = 1_000

function icalEvent(item: Item, stamp: number) {
  const start = startAt(item)
  // Date-times have one-second resolution, so a shorter item would end when it starts.
  const length =
    item.duration === null || item.duration <= 0 ? hour : Math.max(item.duration, second)
  const end = start + length
  return [
    "BEGIN:VEVENT",
    `UID:${escapeText(`${item.key}@everyrss`)}`,
    `DTSTAMP:${icsDate(stamp)}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${escapeText(item.title)}`,
    `URL:${uri(item.url)}`,
    `DESCRIPTION:${escapeText(item.description)}`,
    // RFC 7986's IMAGE, which calendars that show artwork read.
    ...(item.image === null ? [] : [`IMAGE;VALUE=URI;DISPLAY=THUMBNAIL:${uri(item.image)}`]),
    "END:VEVENT",
  ]
}

function renderIcal(feed: Feed) {
  // A proxy for when the calendar was made, so it only changes with new items and its ETag lasts.
  const stamp = latest(feed) ?? feed.now
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//everyrss//everyrss//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(feed.title)}`,
    `X-WR-CALDESC:${escapeText(feed.description)}`,
    ...(feed.image === null ? [] : [`IMAGE;VALUE=URI;DISPLAY=BADGE:${uri(feed.image)}`]),
    ...feed.items.flatMap((item) => icalEvent(item, stamp)),
    "END:VCALENDAR",
  ]
  return `${lines.flatMap(fold).join("\r\n")}\r\n`
}

/** iCalendar at `calendar.ics`, one event per item, for calendars people subscribe to. */
export const ical = (options: FormatOptions = {}) =>
  definePlugin({
    id: "ical",
    formats: [
      {
        file: "calendar.ics",
        contentType: "text/calendar; charset=utf-8",
        render: (feed) => renderIcal(capped(feed, options)),
      } satisfies Format,
    ],
  })

const iso = (value: number) => DateTime.formatIso(DateTime.makeUnsafe(value))

function atomEntry(item: Item) {
  const audio = enclosure(item)
  const links = [
    { "@_rel": "alternate", "@_type": "text/html", "@_href": text(item.url) },
    ...(audio === undefined
      ? []
      : [
          {
            "@_rel": "enclosure",
            "@_type": text(audio.type ?? "audio/mpeg"),
            "@_href": text(audio.url),
            ...(audio.length === undefined ? {} : { "@_length": text(String(audio.length)) }),
          },
        ]),
  ]
  return {
    id: text(item.url),
    title: text(item.title),
    link: links,
    published: iso(item.publishedAt),
    updated: iso(item.publishedAt),
    summary: { "@_type": "html", "#text": text(html(summary(item.description))) },
    content: { "@_type": "html", "#text": text(html(item.description)) },
    author: { name: text(item.author) },
    "media:thumbnail": item.image === null ? undefined : { "@_url": text(item.image) },
    "psc:chapters": simpleChapters(item),
  }
}

function renderAtom(feed: Feed) {
  // Never the render time, so an unchanged feed renders the same bytes and its ETag lasts.
  const updated = latest(feed) ?? 0
  const author = feed.sources.map((source) => source.name).join(", ") || feed.title
  return builder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    feed: {
      "@_xmlns": "http://www.w3.org/2005/Atom",
      "@_xmlns:media": "http://search.yahoo.com/mrss/",
      ...chapterNamespaces(feed, { files: false }),
      id: text(feed.selfUrl),
      title: text(feed.title),
      subtitle: text(feed.description),
      updated: iso(updated),
      link: [
        { "@_rel": "self", "@_type": "application/atom+xml", "@_href": text(feed.selfUrl) },
        { "@_rel": "alternate", "@_type": "text/html", "@_href": text(feed.link) },
      ],
      author: { name: text(author) },
      icon: feed.image === null ? undefined : text(feed.image),
      generator: "everyrss",
      entry: feed.items.map(atomEntry),
    },
  })
}

/** Atom 1.0 at `atom.xml`, with an enclosure link for items that carry audio. */
export const atom = (options: FormatOptions = {}) =>
  definePlugin({
    id: "atom",
    formats: [
      {
        file: "atom.xml",
        contentType: "application/atom+xml; charset=utf-8",
        render: (feed) => renderAtom(capped(feed, options)),
      } satisfies Format,
    ],
  })
