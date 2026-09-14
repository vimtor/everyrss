import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import type { FeedDocument, Item, PluginContext, Source } from "@feedbrew/core"
import { renderRss, rss } from "../src/rss.ts"
import { hideShorts, youtubeRSS } from "../src/youtube.ts"

const source: Source = {
  id: "channel",
  provider: "youtube",
  upstreamKey: "UCHnyfMqiRRG1u-2MsSQLbXA",
  url: "https://www.youtube.com/channel/UCHnyfMqiRRG1u-2MsSQLbXA",
  name: "Example & Co",
  createdAt: 0,
  updatedAt: 0,
}

const entry = (id: string, link: string, day: number) => `<entry>
  <yt:videoId>${id}</yt:videoId><title>${id} &amp; title</title>
  <link rel="alternate" href="${link}"/>
  <published>2026-09-0${day}T12:00:00Z</published><updated>2026-09-07T12:00:00Z</updated>
  <author><name>Example &amp; Co</name></author>
  <media:group><media:description>Description</media:description>
    <media:thumbnail url="https://i.ytimg.com/vi/${id}/hqdefault.jpg"/>
  </media:group>
</entry>`

const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Example &amp; Co</title>
  ${entry("older", "https://www.youtube.com/watch?v=older", 1)}
  ${entry("short", "https://www.youtube.com/shorts/short", 6)}
  ${entry("invalid", "https://www.youtube.com/watch", 7)}
  ${entry("newest", "https://www.youtube.com/watch?v=newest", 4).replace(/<media:thumbnail[^>]*\/>/, "")}
</feed>`
const upstream = `https://www.youtube.com/feeds/videos.xml?channel_id=${source.upstreamKey}`
const emptyState = { etag: undefined, lastModified: undefined }

const Rss = Schema.Struct({
  rss: Schema.Struct({
    version: Schema.Literal("2.0"),
    channel: Schema.Struct({
      title: Schema.String,
      link: Schema.String,
      description: Schema.String,
      image: Schema.Struct({ url: Schema.String, title: Schema.String, link: Schema.String }),
      item: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          link: Schema.String,
          guid: Schema.Struct({ isPermaLink: Schema.Literal("false"), "#text": Schema.String }),
        }),
      ),
    }),
  }),
})

const document = (items: readonly Item[]): FeedDocument => ({
  id: source.id,
  title: source.name,
  link: source.url,
  description: "Latest videos",
  items,
})

test("Matter-style RSS has the channel logo and only the newest standard watch video", async () => {
  const requests: string[] = []
  const context: PluginContext = {
    now: Effect.succeed(0),
    http: {
      get: (url) => {
        requests.push(url)
        return Effect.succeed({
          status: 200,
          headers: {},
          text:
            url === upstream
              ? atom
              : '<html><head><meta name="description" content="ignored"><meta content="https://yt3.googleusercontent.com/logo?a=1&amp;b=2" property="og:image"></head></html>',
        })
      },
    },
  }
  const result = await Effect.runPromise(
    youtubeRSS().sources[0].backends[0].fetch(source, emptyState, context),
  )
  const items = result.items!.map((item, index) => ({
    ...item,
    id: `item${index}`,
  }))
  const retained = await Effect.runPromise(
    Effect.forEach(items, (item) =>
      hideShorts({ unknown: "drop" }).transforms[0]!.apply(item, source, context),
    ),
  )
  expect(retained.filter((item) => item !== null).map((item) => item.url)).toEqual([
    "https://www.youtube.com/watch?v=older",
    "https://www.youtube.com/watch?v=newest",
  ])
  const branded = { ...document(retained.filter((item) => item !== null)), image: result.image }
  const renderer = rss({ limit: 1 }).renderers[0]
  const output = renderer.render(branded, "https://feedbrew.test/f/channel/rss.xml")
  expect(renderer.contentType).toBe("application/xml; charset=utf-8")
  expect(output).toContain("<title><![CDATA[Example & Co]]></title>")
  expect(output).toContain("<description><![CDATA[Latest videos]]></description>")
  expect(output).not.toContain("<content:encoded>")
  expect(output).not.toContain("<dc:creator>")
  expect(output).not.toContain("<media:thumbnail")
  expect(XMLValidator.validate(output)).toBe(true)
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    parseTagValue: false,
    parseAttributeValue: false,
    isArray: (_name, path) => path === "rss.channel.item",
  })
  const channel = Schema.decodeUnknownSync(Rss)(parser.parse(output)).rss.channel
  expect(channel.title).toBe("Example & Co")
  expect(channel.link).toBe(source.url)
  expect(channel.image).toEqual({
    url: "https://yt3.googleusercontent.com/logo?a=1&b=2",
    title: channel.title,
    link: source.url,
  })
  expect(channel.item).toEqual([
    {
      title: "newest & title",
      link: "https://www.youtube.com/watch?v=newest",
      guid: { isPermaLink: "false", "#text": "https://www.youtube.com/watch?v=newest" },
    },
  ])
  expect(requests).toEqual([upstream, source.url])
  expect(branded.items).toHaveLength(2)
  expect(
    renderRss(branded, "https://feedbrew.test/f/channel/rss.xml").match(/<item>/g),
  ).toHaveLength(2)
})

test("an all-Shorts channel renders an empty feed with its logo", async () => {
  const context: PluginContext = {
    now: Effect.succeed(0),
    http: {
      get: (url) =>
        Effect.succeed({
          status: 200,
          headers: {},
          text:
            url === upstream
              ? `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/"><title>Example</title>${entry("short", "https://www.youtube.com/shorts/short", 6)}</feed>`
              : '<meta property="og:image" content="https://yt3.googleusercontent.com/logo"/>',
        }),
    },
  }
  const result = await Effect.runPromise(
    youtubeRSS().sources[0].backends[0].fetch(source, emptyState, context),
  )
  const retained = await Effect.runPromise(
    Effect.forEach(result.items!, (item, index) =>
      hideShorts().transforms[0]!.apply({ ...item, id: `item${index}` }, source, context),
    ),
  )
  const branded = { ...document(retained.filter((item) => item !== null)), image: result.image }
  const output = renderRss(branded, "https://feedbrew.test/f/channel/rss.xml", { limit: 1 })
  expect(XMLValidator.validate(output)).toBe(true)
  expect(output).toContain("<image>")
  expect(output).not.toContain("<item>")
})

test("missing or invalid channel logos fail with typed upstream errors", async () => {
  for (const html of [
    "<html><head></head></html>",
    '<meta property="og:image" content="javascript:alert(1)">',
  ]) {
    const result = await Effect.runPromise(
      Effect.result(
        youtubeRSS().sources[0].backends[0].fetch(source, emptyState, {
          now: Effect.succeed(0),
          http: {
            get: (url) =>
              Effect.succeed({ status: 200, headers: {}, text: url === upstream ? atom : html }),
          },
        }),
      ),
    )
    expect(result._tag).toBe("Failure")
    if (result._tag === "Failure") expect(result.failure._tag).toBe("UpstreamError")
  }
})
