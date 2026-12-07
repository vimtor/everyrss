import { DateTime } from "effect"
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
    "itunes:duration": knownDuration(item.duration) ? clock(item.duration) : undefined,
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
      "@_xmlns:itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd",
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
