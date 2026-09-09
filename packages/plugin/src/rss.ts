import { DateTime, Schema } from "effect"
import { XMLBuilder } from "fast-xml-parser"
import { definePlugin } from "@feedbrew/core"
import type { FeedDocument, Item } from "@feedbrew/core"

export const RssOptions = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
})
export type RssOptions = typeof RssOptions.Type

const builder = new XMLBuilder({
  ignoreAttributes: false,
  cdataPropName: "#cdata",
  suppressEmptyNode: true,
})

function text(value: string) {
  // oxlint-disable-next-line no-control-regex -- XML 1.0 forbids these characters in upstream text.
  const illegalCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
  return value.replace(/[\uD800-\uDFFF]/gu, "\uFFFD").replace(illegalCharacters, "")
}

const cdata = (value: string) => ({ "#cdata": text(value) })
const date = (value: number) => DateTime.toDateUtc(DateTime.makeUnsafe(value)).toUTCString()

function renderItem(item: Item) {
  const summary =
    item.description
      .split(/\r?\n\s*\r?\n/)[0]
      ?.trim()
      .slice(0, 500) ?? ""
  // RSS descriptions are HTML, even inside CDATA; upstream descriptions are plain text.
  const description = summary.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  return {
    title: cdata(item.title),
    description: cdata(description),
    link: text(item.url),
    guid: { "@_isPermaLink": "false", "#text": text(item.url) },
    pubDate: date(item.publishedAt),
  }
}

export function renderRss(
  document: FeedDocument,
  selfUrl: string,
  options: RssOptions = {},
  buildDate?: number,
): string {
  const { limit } = Schema.decodeSync(RssOptions)(options)
  const items = [...document.items]
    .sort((a, b) => b.publishedAt - a.publishedAt || a.upstreamKey.localeCompare(b.upstreamKey))
    .slice(0, limit ?? document.items.length)
  const updated = Math.max(0, ...items.map((item) => item.updatedAt))
  const link = text(document.link || selfUrl)
  return builder.build({
    "?xml": { "@_version": "1.0", "@_encoding": "UTF-8" },
    rss: {
      "@_version": "2.0",
      "@_xmlns:atom": "http://www.w3.org/2005/Atom",
      channel: {
        title: cdata(document.title),
        description: cdata(document.description),
        link,
        image: document.image
          ? { url: text(document.image.url), title: text(document.title), link }
          : undefined,
        generator: "FeedBrew",
        lastBuildDate: date(buildDate ?? updated),
        "atom:link": { "@_href": text(selfUrl), "@_rel": "self", "@_type": "application/rss+xml" },
        item: items.map(renderItem),
      },
    },
  })
}

export function rss(options: RssOptions = {}) {
  const parsed = Schema.decodeSync(RssOptions)(options)
  return definePlugin({
    id: "rss",
    version: `4:${parsed.limit ?? "all"}`,
    renderers: [
      {
        id: "rss.xml",
        revision: `4:${parsed.limit ?? "all"}`,
        contentType: "application/xml; charset=utf-8",
        render: (document, selfUrl) => renderRss(document, selfUrl, parsed),
      },
    ],
  })
}
