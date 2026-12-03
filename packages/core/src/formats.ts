import { DateTime } from "effect"
import { XMLBuilder } from "fast-xml-parser"
import { definePlugin } from "./plugin.ts"
import type { Format } from "./plugin.ts"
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

const providerName = (feed: Feed) => (feed.source.provider === "youtube" ? "YouTube" : "Spotify")

const summary = (value: string) =>
  value
    .split(/\r?\n\s*\r?\n/)[0]
    ?.trim()
    .slice(0, 500) ?? ""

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

export function renderRss(feed: Feed, options: RssOptions = {}) {
  const buildDate = options.buildDate ?? feed.items[0]?.publishedAt ?? 0
  const link = text(feed.source.url)
  return builder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    rss: {
      "@_version": "2.0",
      "@_xmlns:atom": "http://www.w3.org/2005/Atom",
      "@_xmlns:media": "http://search.yahoo.com/mrss/",
      channel: {
        title: cdata(feed.source.name),
        link,
        description: cdata(`${feed.source.name} on ${providerName(feed)}, via everyrss`),
        image:
          feed.source.image === null
            ? undefined
            : { url: text(feed.source.image), title: text(feed.source.name), link },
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

const rssFormat: Format = {
  file: "rss.xml",
  contentType: "application/xml; charset=utf-8",
  render: (feed) => renderRss(feed),
}

export const rss = () => definePlugin({ id: "rss", formats: [rssFormat] })

/** RSS for Matter, which only picks up new items when the build date moves. */
export const matter = () =>
  definePlugin({
    id: "matter",
    formats: [
      {
        ...rssFormat,
        file: "matter.xml",
        live: true,
        render: (feed) => renderRss(feed, { buildDate: feed.now, summary: true }),
      },
    ],
  })

/** JSON Feed 1.1, with everyrss fields under `_everyrss`. */
export const json = () =>
  definePlugin({
    id: "json",
    formats: [
      {
        file: "feed.json",
        contentType: "application/feed+json; charset=utf-8",
        render: (feed) =>
          JSON.stringify({
            version: "https://jsonfeed.org/version/1.1",
            title: feed.source.name,
            home_page_url: feed.source.url,
            feed_url: feed.selfUrl,
            description: `${feed.source.name} on ${providerName(feed)}, via everyrss`,
            ...(feed.source.image === null ? {} : { icon: feed.source.image }),
            ...(feed.related.length === 0 ? {} : { _everyrss: { related: feed.related } }),
            items: feed.items.map((item) => ({
              id: item.key,
              url: item.url,
              title: item.title,
              content_text: item.description,
              date_published: DateTime.formatIso(DateTime.makeUnsafe(item.publishedAt)),
              authors: [{ name: item.author }],
              ...(item.image === null ? {} : { image: item.image }),
              _everyrss: { kind: item.kind, duration: item.duration, ...item.metadata },
            })),
          }),
      },
    ],
  })
