import { expect, test } from "bun:test"
import { Effect } from "effect"
import { applePodcasts } from "../src/apple.ts"
import { createEngine } from "../src/engine.ts"
import { NotFound } from "../src/errors.ts"
import { rss } from "../src/formats.ts"
import { memoryStore } from "../src/store-core.ts"
import { fakeHttp, reply } from "./fixtures.ts"

const showId = "1502871393"
const feedUrl = "https://feeds.example/all-in.xml"
const artwork = "https://art.example/show.png"

const show = {
  wrapperType: "track",
  kind: "podcast",
  collectionId: Number(showId),
  collectionName: "All-In & Friends",
  trackName: "All-In & Friends",
  artworkUrl600: artwork,
  feedUrl,
}

const podcast = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>All-In &amp; Friends</title>
    <link>https://example.com/show</link>
    <language>en-us</language>
    <itunes:author>All-In Podcast, LLC</itunes:author>
    <itunes:image href="https://art.example/channel.png" />
    <item>
      <title>Episode One &amp; More &#8212; Live</title>
      <pubDate>Sat, 05 Dec 2026 00:24:00 +0000</pubDate>
      <guid isPermaLink="false">ep-1</guid>
      <link>https://example.com/episodes/1</link>
      <content:encoded><![CDATA[<p>Show notes</p>]]></content:encoded>
      <enclosure url="https://audio.example/1.mp3" length="124797547" type="audio/mpeg" />
      <itunes:duration>01:02:03</itunes:duration>
      <itunes:image href="https://art.example/1.png" />
    </item>
    <item>
      <title>Episode Zero</title>
      <pubDate>Fri, 04 Dec 2026 00:24:00 +0000</pubDate>
      <description>Older notes</description>
      <enclosure url="https://audio.example/0.mp3" length="77256450" type="audio/mpeg" />
      <itunes:duration>53:28</itunes:duration>
    </item>
  </channel>
</rss>`

function fixture() {
  const conditional: (string | undefined)[] = []
  const state: {
    shows: Record<string, unknown>[]
    etag: string
    feed: string
    lookupStatus: number
    feedStatus: number
  } = {
    shows: [show],
    etag: "",
    feed: podcast,
    lookupStatus: 200,
    feedStatus: 200,
  }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.hostname === "itunes.apple.com") {
      expect(url.searchParams.get("entity")).toBe("podcast")
      expect(url.searchParams.get("id")).toBe(showId)
      if (state.lookupStatus !== 200) return reply("", state.lookupStatus)
      return reply(JSON.stringify({ resultCount: state.shows.length, results: state.shows }))
    }
    expect(url.href).toBe(feedUrl)
    conditional.push(request.headers["if-none-match"])
    if (state.feedStatus !== 200) return reply("", state.feedStatus)
    if (state.etag && request.headers["if-none-match"] === state.etag) return reply("", 304)
    return reply(state.feed, 200, state.etag ? { etag: state.etag } : {})
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [applePodcasts(), rss()],
  })
  return { state, engine, requests, conditional }
}

test("Show and episode links resolve to the show's public feed, with its audio", async () => {
  const { engine } = fixture()
  expect(
    await Effect.runPromise(
      engine.locate(`https://podcasts.apple.com/us/podcast/all-in/id${showId}?i=1000635662930`),
    ),
  ).toBe(`apple/${showId}`)
  expect(
    await Effect.runPromise(engine.locate(`https://podcasts.apple.com/gb/podcast/id${showId}`)),
  ).toBe(`apple/${showId}`)
  const source = await Effect.runPromise(engine.open("apple", showId))
  expect(source).toMatchObject({
    name: "All-In & Friends",
    image: artwork,
    url: `https://podcasts.apple.com/us/podcast/id${showId}`,
  })
  expect(source.feed).toEqual([
    expect.objectContaining({
      key: "apple:ep-1",
      url: "https://example.com/episodes/1",
      title: "Episode One & More — Live",
      // Show notes arrive as HTML; everyrss descriptions are text.
      description: "Show notes",
      author: "All-In Podcast, LLC",
      publishedAt: Date.UTC(2026, 11, 5, 0, 24),
      duration: 3_723_000,
      image: "https://art.example/1.png",
      kind: "episode",
      metadata: {
        enclosure: {
          url: "https://audio.example/1.mp3",
          type: "audio/mpeg",
          length: 124_797_547,
        },
      },
      language: "en-us",
    }),
    // Without a link or a guid, an episode stands for its audio file.
    expect.objectContaining({
      key: "apple:https://audio.example/0.mp3",
      url: "https://audio.example/0.mp3",
      description: "Older notes",
      duration: 3_208_000,
      image: "https://art.example/channel.png",
      language: "en-us",
    }),
  ])
  const rendered = await Effect.runPromise(
    engine.render(source, "rss.xml", `https://everyrss.com/apple/${showId}/rss.xml`),
  )
  expect(rendered.body).toContain(
    '<enclosure url="https://audio.example/1.mp3" type="audio/mpeg" length="124797547"/>',
  )
})

test("Show notes become text, and enclosures keep only what they can use", async () => {
  const { state, engine } = fixture()
  state.feed = `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Show</title>
    <item>
      <guid>ep-2</guid>
      <content:encoded><![CDATA[<p>It&#8217;s   <b>here</b> &amp;amp; now.<br>Second line</p><script>track()</script><p>2 &lt; 3</p>]]></content:encoded>
      <enclosure url="https://audio.example/2.mp3" length="" type="audio/mpeg" />
    </item>
    <item>
      <guid>ep-3</guid>
      <enclosure url="" length="12" type="audio/mpeg" />
    </item>
  </channel></rss>`
  const source = await Effect.runPromise(engine.open("apple", showId))
  expect(source.feed?.[0]).toMatchObject({
    description: "It\u2019s here &amp; now.\nSecond line\n\n2 < 3",
    duration: null,
    metadata: { enclosure: { url: "https://audio.example/2.mp3", type: "audio/mpeg" } },
  })
  expect(source.feed?.[0]?.language).toBeUndefined()
  expect(source.feed?.[1]?.metadata).toEqual({})
})

test("A show without a public feed is not found, with a clear message", async () => {
  const { state, engine } = fixture()
  const { feedUrl: _unused, ...withoutFeed } = show
  state.shows = [withoutFeed]
  const error = await Effect.runPromise(Effect.flip(engine.open("apple", showId)))
  expect(error).toBeInstanceOf(NotFound)
  expect(error.message).toContain("no public feed")
})

test("An unknown show is not found", async () => {
  const { state, engine } = fixture()
  state.shows = []
  const error = await Effect.runPromise(Effect.flip(engine.open("apple", showId)))
  expect(error).toBeInstanceOf(NotFound)
  expect(error.message).toBe("Show not found on Apple Podcasts")
})

test("A feed with no episodes is an empty feed, not an error", async () => {
  const { state, engine } = fixture()
  state.feed = `<rss><channel><title>All-In &amp; Friends</title></channel></rss>`
  const source = await Effect.runPromise(engine.open("apple", showId))
  expect(source.feed).toEqual([])
})

test("An episode whose guid changes keeps one item, by its audio file", async () => {
  const { engine, state } = fixture()
  const first = await Effect.runPromise(engine.open("apple", showId))
  state.feed = podcast.replace('<guid isPermaLink="false">ep-1</guid>', "<guid>prx_ep-1</guid>")
  const next = await Effect.runPromise(engine.refresh(first))
  expect(next.items.map((item) => item.key)).toEqual([
    "apple:prx_ep-1",
    "apple:https://audio.example/0.mp3",
  ])
  expect(next.items[0]).toEqual({ ...first.items[0]!, key: "apple:prx_ep-1" })
})

test("Unchanged feeds come back as 304 through their ETag, and the feed stays as it was", async () => {
  const { engine, state, conditional } = fixture()
  state.etag = '"v1"'
  const first = await Effect.runPromise(engine.open("apple", showId))
  expect(first.validators).toEqual({ [feedUrl]: '"v1"' })
  const second = await Effect.runPromise(engine.refresh(first))
  expect(conditional).toEqual([undefined, '"v1"'])
  expect(second.feed).toEqual(first.feed)
})

test("Failing lookups and feeds fail upstream or rate limited, never as a missing show", async () => {
  const failureOf = async (lookupStatus: number, feedStatus = 200) => {
    const { state, engine } = fixture()
    Object.assign(state, { lookupStatus, feedStatus })
    const result = await Effect.runPromise(Effect.result(engine.open("apple", showId)))
    return result._tag === "Failure" ? result.failure : undefined
  }
  expect(await failureOf(503)).toMatchObject({ _tag: "UpstreamError" })
  expect(await failureOf(429)).toMatchObject({ _tag: "RateLimited" })
  // The podcast's own host refusing us is about that show only, so Apple isn't cooled down.
  for (const status of [403, 404, 429, 503])
    expect(await failureOf(200, status)).toMatchObject({
      _tag: "UpstreamError",
      message: `The podcast's feed returned ${status}`,
    })
})
