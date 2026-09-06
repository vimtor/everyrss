import { DateTime } from "effect"
import { definePlugin } from "@myfeed/core"
import type { FeedDocument, Item } from "@myfeed/core"

function xml(text: string) {
  // oxlint-disable-next-line no-control-regex -- XML 1.0 forbids these characters in upstream text.
  const illegalCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g
  return text
    .replace(illegalCharacters, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function renderItem(item: Item) {
  const summary =
    item.description
      .split(/\r?\n\s*\r?\n/)[0]
      ?.trim()
      .slice(0, 500) ?? ""
  const image = item.image
  const picture = image
    ? `<p><a href="${xml(item.url)}"><img src="${xml(image.url)}" alt="${xml(item.title)}" width="${image.width}" height="${image.height}" /></a></p>`
    : ""
  const html = `${picture}<p>${xml(item.description).replace(/\r?\n/g, "<br />")}</p><p><a href="${xml(item.url)}">Open original</a></p>`
  return `<item>
<guid isPermaLink="false">${xml(item.upstreamKey)}</guid>
<title>${xml(item.title)}</title>
<link>${xml(item.url)}</link>
<description>${xml(summary)}</description>
<dc:creator>${xml(item.author)}</dc:creator>
<pubDate>${DateTime.toDateUtc(DateTime.makeUnsafe(item.publishedAt)).toUTCString()}</pubDate>
<content:encoded><![CDATA[${html.replace(/]]>/g, "]]]]><![CDATA[>")}]]></content:encoded>
${image ? `<media:thumbnail url="${xml(image.url)}" width="${image.width}" height="${image.height}" />` : ""}
</item>`
}

export function renderRss(document: FeedDocument, selfUrl: string): string {
  const updated = Math.max(0, ...document.items.map((item) => item.updatedAt))
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
<title>${xml(document.title)}</title>
<link>${xml(document.link || selfUrl)}</link>
<description>${xml(document.description)}</description>
<lastBuildDate>${DateTime.toDateUtc(DateTime.makeUnsafe(updated)).toUTCString()}</lastBuildDate>
<atom:link href="${xml(selfUrl)}" rel="self" type="application/rss+xml" />
${document.items.map(renderItem).join("\n")}
</channel>
</rss>
`
}

export function rss() {
  return definePlugin({
    id: "rss",
    version: "1",
    renderers: [
      {
        id: "rss.xml",
        revision: "1",
        contentType: "application/rss+xml; charset=utf-8",
        render: renderRss,
      },
    ],
  })
}
