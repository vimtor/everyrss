import { expect, test } from "bun:test"
import { Effect } from "effect"
import { applePodcasts, applePodcastsPage } from "../src/apple.ts"
import { createEngine } from "../src/engine.ts"
import { NotFound } from "../src/errors.ts"
import { rss } from "../src/formats.ts"
import { toEnclosure } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import { fallback } from "../src/utils.ts"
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

// Real responses for 99% Invisible, trimmed to what the page backend reads: its show page, its
// episodes page with four episodes (one for subscribers only), those episodes' own pages and four
// episodes of its feed. Apple knows "The Giant Thanksgiving Balloons" by another guid than the feed.
const fixtureText = (name: string) => Bun.file(new URL(`fixtures/${name}`, import.meta.url)).text()
const invisible = "394775318"
const showPage = await fixtureText("apple-show-page.html")
const episodesPage = await fixtureText("apple-episodes-page.html")
const feed99 = await fixtureText("apple-feed.xml")
const episodePages = Object.fromEntries(
  await Promise.all(
    ["1000803843615", "1000803834537", "1000802594166"].map(
      async (id) => [id, await fixtureText(`apple-episode-page-${id}.html`)] as const,
    ),
  ),
)
const showArt =
  "https://is1-ssl.mzstatic.com/image/thumb/Podcasts211/v4/79/d0/35/79d035ea-9043-b43e-7380-33cd47bd968b/mza_2606971010425550919.jpg/600x600bb.jpg"
const lookup99 = {
  collectionId: Number(invisible),
  collectionName: "99% Invisible",
  trackName: "99% Invisible",
  feedUrl: "https://feeds.simplecast.com/BqbsxVfO",
  artworkUrl600: showArt,
}
const latest = "apple:4a118c00-1da3-4098-8679-1cf7c8cc9da3"
const trading = "apple:745141e5-3ac3-4b1d-84b3-33a05fe67cca"
const lawyer = "apple:372c1695-ba15-4586-99f7-64cfccf125a2"
const balloons = "apple:dbe40ba0-c0d6-406e-826f-1a1de809bf02"
/** Apple's guid for the balloons episode. */
const balloonsOnApple = "apple:c771429f-d57b-43b1-872f-19581fdf77c2"

/** Feed items without the episodes titled here, for a feed that hasn't published them yet. */
const without = (...titles: string[]) =>
  titles.reduce(
    (feed, title) =>
      feed.replace(
        new RegExp(`\\s*<item>(?:(?!</item>)[\\s\\S])*<title>${title}</title>[\\s\\S]*?</item>`),
        "",
      ),
    feed99,
  )

/** Apple's lookup, the show's feed and Apple's pages, with the lookup and feed up until told. */
function backends(plugins: "api" | "page" | "fallback" = "fallback") {
  const state = {
    lookup: "up" as "up" | "down" | "limited" | "missing",
    feed: feed99,
    feedStatus: 200,
    episodes: episodesPage,
    episodeStatus: 200,
    episodePages: { ...episodePages } as Record<string, string>,
    pageStatus: 200,
  }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.host === "itunes.apple.com") {
      if (state.lookup === "down") return reply("", 503)
      if (state.lookup === "limited") return reply("", 429, { "retry-after": "60" })
      const results = state.lookup === "missing" ? [] : [lookup99]
      return reply(JSON.stringify({ resultCount: results.length, results }))
    }
    if (url.host === "feeds.simplecast.com") {
      if (state.feedStatus !== 200) return reply("", state.feedStatus)
      if (request.headers["if-none-match"] === '"v1"') return reply("", 304)
      return reply(state.feed, 200, { etag: '"v1"' })
    }
    if (url.host !== "podcasts.apple.com") return undefined
    if (state.pageStatus !== 200) return reply("", state.pageStatus)
    if (url.pathname === `/us/podcast/podcast/id${invisible}/episodes`) return reply(state.episodes)
    if (url.pathname !== `/us/podcast/id${invisible}`) return reply("", 404)
    const episode = url.searchParams.get("i")
    if (episode === null) return reply(showPage)
    if (state.episodeStatus !== 200) return reply("", state.episodeStatus)
    const page = state.episodePages[episode]
    return page === undefined ? reply("", 404) : reply(page)
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      plugins === "api"
        ? applePodcasts()
        : plugins === "page"
          ? applePodcastsPage()
          : fallback([applePodcasts(), applePodcastsPage()]),
      rss(),
    ],
  })
  const pageRequests = () =>
    requests.filter((request) => request.includes("podcasts.apple.com/")).length
  return { state, engine, requests, pageRequests }
}

test("The show page gives a show's name and artwork as Apple's lookup does, and its free episodes", async () => {
  const { engine, requests } = backends("page")
  expect(
    await Effect.runPromise(
      engine.locate(`https://podcasts.apple.com/us/podcast/99-invisible/id${invisible}?i=1`),
    ),
  ).toBe(`apple/${invisible}`)
  const source = await Effect.runPromise(engine.open("apple", invisible))
  expect(source).toMatchObject({
    name: "99% Invisible",
    image: showArt,
    url: `https://podcasts.apple.com/us/podcast/id${invisible}`,
  })
  // The subscriber-only episode is left out; the others' own pages give their links and notes.
  expect(source.items.map((item) => item.key)).toEqual([latest, trading, balloonsOnApple])
  expect(source.items[0]).toEqual({
    key: latest,
    url: "https://99percentinvisible.org/?p=48896",
    title: "Are They Dead Yet?",
    description: expect.stringMatching(
      /^The surprisingly complicated business of deciding who gets remembered and how\.\n\n/,
    ),
    author: "99% Invisible",
    publishedAt: Date.UTC(2026, 11, 8, 9),
    duration: 1_633_000,
    image: showArt,
    kind: "episode",
    metadata: {
      enclosure: {
        url: expect.stringContaining("/episodes/c627e39e-a5c6-4f40-920f-59a01e9492bd/audio/"),
        type: "audio/mpeg",
      },
    },
  })
  expect(source.items[1]?.image).toBe(
    "https://is1-ssl.mzstatic.com/image/thumb/Podcasts221/v4/db/c1/60/dbc16057-25aa-cf75-1fa0-8c4e8b3b7dae/mza_6702801729598396734.jpeg/3000x3000bb.jpg",
  )
  expect(requests).not.toContain(
    `GET https://podcasts.apple.com/us/podcast/id${invisible}?i=1000805289687`,
  )
})

test("Both backends give a new episode the same item, apart from its artwork and audio size", async () => {
  const fromAPI = await Effect.runPromise(backends("api").engine.open("apple", invisible))
  const { engine, state } = backends()
  state.feed = without("Are They Dead Yet\\?")
  const first = await Effect.runPromise(engine.open("apple", invisible))
  state.lookup = "down"
  const fromPage = await Effect.runPromise(engine.refresh(first))
  const expected = fromAPI.items.find((item) => item.key === latest)!
  const added = fromPage.items.find((item) => item.key === latest)!
  const { length, ...audio } = toEnclosure(expected.metadata.enclosure)!
  expect(length).toBe(26_472_732)
  // The feed's author and language carry over from the episodes the feed already has.
  expect(added).toEqual({ ...expected, image: showArt, metadata: { enclosure: audio } })
})

test("The page runs only when the lookup or the feed fails, and keeps what the feed said", async () => {
  const { engine, state, pageRequests } = backends()
  const first = await Effect.runPromise(engine.open("apple", invisible))
  expect(first.items.map((item) => item.key)).toEqual([latest, trading, lawyer, balloons])
  // Unchanged episodes come back as 304, which is an answer: the page doesn't run.
  const unchanged = await Effect.runPromise(engine.refresh(first))
  expect(unchanged.items).toEqual(first.items)
  expect(pageRequests()).toBe(0)

  // Every episode on the page is known, by its guid or by its audio: no episode page is read.
  for (const failing of [() => (state.lookup = "down"), () => (state.feedStatus = 503)]) {
    Object.assign(state, { lookup: "up", feedStatus: 200 })
    failing()
    const known = await Effect.runPromise(engine.refresh(unchanged))
    expect(known.items).toEqual(first.items)
    expect(known.validators).toEqual(first.validators)
  }
  expect(pageRequests()).toBe(2)
})

test("Episodes from the page give way to the feed's when it's back, with no duplicates", async () => {
  const { engine, state } = backends()
  state.feed = without("Are They Dead Yet\\?", "The Giant Thanksgiving Balloons")
  const first = await Effect.runPromise(engine.open("apple", invisible))
  state.feedStatus = 404
  const during = await Effect.runPromise(engine.refresh(first))
  expect(during.items.map((item) => item.key)).toEqual([latest, trading, lawyer, balloonsOnApple])

  Object.assign(state, { feed: feed99, feedStatus: 200 })
  const after = await Effect.runPromise(engine.refresh({ ...during, validators: {} }))
  const fromAPI = await Effect.runPromise(backends("api").engine.open("apple", invisible))
  // Apple's guid for the balloons gives way to the feed's, by their shared audio file.
  expect(after.items).toEqual(fromAPI.items)
})

test("The page reads at most ten new episodes per refresh, newest first", async () => {
  const { engine, state, requests } = backends("page")
  const page = JSON.parse(
    /id="serialized-server-data">([\s\S]*?)<\/script>/.exec(episodesPage)![1]!,
  )
  const shelf = page.data[0].data.shelves[0]
  const [, lockup] = shelf.items
  shelf.items = Array.from({ length: 12 }, (_, index) => ({
    ...lockup,
    id: String(index),
    releaseDate: `2026-11-${String(index + 1).padStart(2, "0")}T09:00:00Z`,
    mediaEnclosures: [
      { ...lockup.mediaEnclosures[0], streamUrl: `https://audio.example/${index}.mp3` },
    ],
    playAction: { episodeOffer: { guid: `guid-${index}` } },
  }))
  state.episodes = episodesPage.replace(
    /(id="serialized-server-data">)[\s\S]*?(<\/script>)/,
    `$1${JSON.stringify(page)}$2`,
  )
  for (let index = 0; index < 12; index++)
    state.episodePages[String(index)] = episodePages["1000803843615"]!
  const first = await Effect.runPromise(engine.open("apple", invisible))
  const asked = () => requests.filter((request) => request.includes("?i="))
  expect(asked()).toHaveLength(10)
  expect(first.items.map((item) => item.key)).toEqual(
    Array.from({ length: 10 }, (_, index) => `apple:guid-${11 - index}`),
  )
  // The next refresh reads the two left.
  const next = await Effect.runPromise(engine.refresh(first))
  expect(asked().slice(10)).toEqual([
    `GET https://podcasts.apple.com/us/podcast/id${invisible}?i=1`,
    `GET https://podcasts.apple.com/us/podcast/id${invisible}?i=0`,
  ])
  expect(next.items).toHaveLength(12)
})

test("An episode whose page fails waits, and the refresh fails only when every page does", async () => {
  const { engine, state } = backends("page")
  state.episodeStatus = 503
  const failed = await Effect.runPromise(Effect.result(engine.open("apple", invisible)))
  expect(failed).toMatchObject({ failure: { _tag: "UpstreamError" } })
  state.episodeStatus = 429
  const limited = await Effect.runPromise(Effect.result(engine.open("apple", invisible)))
  expect(limited).toMatchObject({ failure: { _tag: "RateLimited" } })
  // Missing episode pages don't make the show missing.
  state.episodeStatus = 200
  const pages = state.episodePages
  state.episodePages = {}
  const missing = await Effect.runPromise(Effect.result(engine.open("apple", invisible)))
  expect(missing).toMatchObject({ failure: { _tag: "UpstreamError" } })

  state.episodePages = pages

  delete state.episodePages["1000803834537"]
  state.episodeStatus = 200
  const source = await Effect.runPromise(engine.open("apple", invisible))
  expect(source.items.map((item) => item.key)).toEqual([latest, balloonsOnApple])
})

const pageFailure = async (change: (state: ReturnType<typeof backends>["state"]) => void) => {
  const { engine, state } = backends("page")
  change(state)
  const result = await Effect.runPromise(Effect.result(engine.open("apple", invisible)))
  return result._tag === "Failure" ? result.failure : undefined
}

test("A missing show is not found, and a changed or limited page fails so a fallback can move on", async () => {
  expect(await pageFailure((state) => (state.pageStatus = 404))).toMatchObject({
    _tag: "NotFound",
    message: "Show not found on Apple Podcasts",
  })
  expect(await pageFailure((state) => (state.pageStatus = 429))).toMatchObject({
    _tag: "RateLimited",
  })
  expect(await pageFailure((state) => (state.pageStatus = 500))).toMatchObject({
    _tag: "UpstreamError",
  })
  expect(await pageFailure((state) => (state.episodes = "<html></html>"))).toMatchObject({
    _tag: "UpstreamError",
    message: "Apple Podcasts' page changed",
  })
  expect(
    await pageFailure(
      (state) => (state.episodes = episodesPage.replaceAll('"episode"', '"other"')),
    ),
  ).toMatchObject({ _tag: "UpstreamError", message: "Apple Podcasts' episodes page changed" })
})

test("A show Apple doesn't know stops at the lookup, and one Apple's pages don't have is not found", async () => {
  const { engine, state, pageRequests } = backends()
  state.lookup = "missing"
  const missing = await Effect.runPromise(Effect.result(engine.open("apple", invisible)))
  expect(missing).toMatchObject({ failure: { _tag: "NotFound" } })
  expect(pageRequests()).toBe(0)

  state.lookup = "limited"
  state.pageStatus = 404
  const gone = await Effect.runPromise(Effect.result(engine.open("apple", invisible)))
  expect(gone).toMatchObject({ failure: { _tag: "NotFound" } })
})
