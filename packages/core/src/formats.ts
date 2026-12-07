import { DateTime, Option, Schema } from "effect"
import { XMLBuilder } from "fast-xml-parser"
import { definePlugin } from "./plugin-core.ts"
import type { Format } from "./plugin-core.ts"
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

export interface FormatOptions {
  /** Most items to include, newest first. Default: all the feed has. */
  readonly limit?: number
}

interface RssOptions {
  /** Defaults to the newest item's date, so it only changes with new content. */
  readonly buildDate?: number
  /** Only the first paragraph of each description, up to 500 characters. */
  readonly summary?: boolean
}

function rssItem(item: Item, options: RssOptions) {
  return {
    title: cdata(item.title),
    link: text(item.url),
    guid: { "@_isPermaLink": "false", "#text": text(item.url) },
    pubDate: date(item.publishedAt),
    description: cdata(html(options.summary ? summary(item.description) : item.description)),
    "media:thumbnail": item.image === null ? undefined : { "@_url": text(item.image) },
  }
}

function renderRss(feed: Feed, options: RssOptions = {}) {
  const buildDate = options.buildDate ?? feed.items[0]?.publishedAt ?? 0
  const link = text(feed.link)
  return builder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    rss: {
      "@_version": "2.0",
      "@_xmlns:atom": "http://www.w3.org/2005/Atom",
      "@_xmlns:media": "http://search.yahoo.com/mrss/",
      channel: {
        title: cdata(feed.title),
        link,
        description: cdata(feed.description),
        image:
          feed.image === null
            ? undefined
            : { url: text(feed.image), title: text(feed.title), link },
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

const iso = (value: number) => DateTime.formatIso(DateTime.makeUnsafe(value))

const Enclosure = Schema.Struct({
  url: Schema.String,
  type: Schema.optionalKey(Schema.String),
  length: Schema.optionalKey(Schema.Finite),
})

/** An audio enclosure a provider stores under `item.metadata.enclosure`. */
const enclosure = (item: Item) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Enclosure)(item.metadata.enclosure))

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
            ...(audio.length === undefined ? {} : { "@_length": String(audio.length) }),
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
  }
}

function renderAtom(feed: Feed) {
  const updated = feed.items[0]?.publishedAt ?? feed.now
  const author = feed.sources.map((source) => source.name).join(", ") || feed.title
  return builder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    feed: {
      "@_xmlns": "http://www.w3.org/2005/Atom",
      "@_xmlns:media": "http://search.yahoo.com/mrss/",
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
