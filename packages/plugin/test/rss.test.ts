import { expect, test } from "bun:test"
import { Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import type { FeedDocument } from "@feedbrew/core"
import { renderRss } from "../src/rss.ts"

const Channel = Schema.Struct({
  rss: Schema.Struct({
    channel: Schema.Struct({
      title: Schema.String,
      description: Schema.String,
      link: Schema.String,
      lastBuildDate: Schema.String,
      "atom:link": Schema.Struct({ href: Schema.String }),
      item: Schema.Struct({
        title: Schema.String,
        description: Schema.String,
        link: Schema.String,
        guid: Schema.Struct({ "#text": Schema.String, isPermaLink: Schema.Literal("false") }),
      }),
    }),
  }),
})

test("RSS round-trips CDATA terminators, Unicode, and URLs without injecting markup", () => {
  const document: FeedDocument = {
    id: "encoding",
    title: 'A & <B> "quoted" 😀 ]]> again ]]>',
    description: "Text\u0000\uFFFF\uD800",
    link: "https://example.com/?a=1&b=2",
    items: [
      {
        id: "item1",
        upstreamKey: "provider:item",
        sourceId: "source1",
        title: "Video & <title> 😀 ]]> again ]]>",
        description: '<script>alert("bad")</script> & text\n\nSecond paragraph',
        url: "https://example.com/watch?v=video&lang=en",
        author: "Author",
        publishedAt: 0,
        updatedAt: 86_400_000,
        metadata: {},
      },
    ],
  }
  const self = "https://feedbrew.test/f/encoding/rss.xml?limit=50&key=a%26b"
  const output = renderRss(document, self)
  expect(XMLValidator.validate(output)).toBe(true)
  expect(output).toContain("<![CDATA[")
  expect(output).not.toContain("<script>")
  expect(output).not.toContain("Second paragraph")
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    parseTagValue: false,
    parseAttributeValue: false,
  })
  const channel = Schema.decodeUnknownSync(Channel)(parser.parse(output)).rss.channel
  expect(channel.title).toBe(document.title)
  expect(channel.description).toBe("Text�")
  expect(channel.link).toBe(document.link)
  expect(channel["atom:link"].href).toBe(self)
  expect(channel.lastBuildDate).toBe("Fri, 02 Jan 1970 00:00:00 GMT")
  expect(channel.item).toEqual({
    title: document.items[0]!.title,
    description: '&lt;script&gt;alert("bad")&lt;/script&gt; &amp; text',
    link: document.items[0]!.url,
    guid: { "#text": document.items[0]!.url, isPermaLink: "false" },
  })
})
