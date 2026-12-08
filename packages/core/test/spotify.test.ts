import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { spotifyAPI, spotifyEmbed } from "../src/spotify.ts"
import { memoryStore } from "../src/store-core.ts"
import { fallback } from "../src/utils.ts"
import { fakeHttp, reply } from "./fixtures.ts"

const showId = "2IqXAVFR4e0Bmyjsdc8QzF"
const episodeId = "2Ygvem599PTPNf2H8xHU6x"
const show = { id: showId, name: "All-In", images: [{ url: "https://i.scdn.co/show" }] }
const episode = {
  id: episodeId,
  name: "Episode",
  description: "Notes",
  release_date: "2026-09",
  duration_ms: 1000,
  explicit: false,
  language: "es",
  languages: ["es"],
  images: [],
}

function fixture(episodes: unknown[] = [episode, null]) {
  const conditional: (string | undefined)[] = []
  const state = { tokens: 0, expire: false, etag: "", conditional }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.host === "accounts.spotify.com") {
      expect(request.body).toBe("grant_type=client_credentials")
      expect(request.headers.authorization).toBe(`Basic ${btoa("id:secret")}`)
      return reply(JSON.stringify({ access_token: `token${++state.tokens}`, expires_in: 3600 }))
    }
    expect(url.searchParams.get("market")).toBe("ES")
    if (state.expire) {
      state.expire = false
      return reply("", 401)
    }
    expect(request.headers.authorization).toBe(`Bearer token${state.tokens}`)
    if (url.pathname === `/v1/episodes/${episodeId}`) return reply(JSON.stringify({ show }))
    if (url.pathname === `/v1/shows/${showId}`) return reply(JSON.stringify(show))
    if (url.pathname === `/v1/shows/${showId}/episodes`) {
      state.conditional.push(request.headers["if-none-match"])
      if (state.etag && request.headers["if-none-match"] === state.etag) return reply("", 304)
      return reply(JSON.stringify({ items: episodes }), 200, state.etag ? { etag: state.etag } : {})
    }
    return undefined
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [spotifyAPI({ clientId: "id", clientSecret: "secret", market: "ES" }), rss()],
  })
  return { state, engine, requests }
}

test("Episode links resolve to their show, and show feeds list episodes linking to Spotify", async () => {
  const { engine, state } = fixture()
  expect(
    await Effect.runPromise(
      engine.locate(`https://open.spotify.com/intl-es/episode/${episodeId}?si=x`),
    ),
  ).toBe(`spotify/${showId}`)
  const source = await Effect.runPromise(engine.open("spotify", showId))
  expect(source).toMatchObject({ name: "All-In", image: "https://i.scdn.co/show" })
  expect(source.feed).toEqual([
    expect.objectContaining({
      key: `spotify:${episodeId}`,
      url: `https://open.spotify.com/episode/${episodeId}`,
      publishedAt: Date.UTC(2026, 8, 1),
      duration: 1000,
      language: "es",
      kind: "episode",
    }),
  ])
  expect(state.tokens).toBe(1)
})

test("Episode languages come from the language list, and stay out when Spotify does not know", async () => {
  const listed = { ...episode, language: undefined, languages: ["fr", "en"] }
  const silent = {
    ...episode,
    id: "2Ygvem599PTPNf2H8xHU6y",
    language: undefined,
    languages: undefined,
  }
  const { engine } = fixture([listed, silent])
  const source = await Effect.runPromise(engine.open("spotify", showId))
  const byKey = new Map(source.feed?.map((entry) => [entry.key, entry]))
  expect(byKey.get(`spotify:${listed.id}`)?.language).toBe("fr")
  expect(byKey.get(`spotify:${silent.id}`)).not.toHaveProperty("language")
})

test("An expired token is replaced once", async () => {
  const { engine, state } = fixture()
  const source = await Effect.runPromise(engine.open("spotify", showId))
  state.expire = true
  await Effect.runPromise(engine.refresh(source))
  expect(state.tokens).toBe(2)
})

test("Unchanged episodes come back as 304 through their ETag, and the feed stays as it was", async () => {
  const { engine, state } = fixture()
  state.etag = '"v1"'
  const first = await Effect.runPromise(engine.open("spotify", showId))
  expect(first.validators).toEqual({ [`shows/${showId}/episodes?limit=50`]: '"v1"' })
  const second = await Effect.runPromise(engine.refresh(first))
  expect(state.conditional).toEqual([undefined, '"v1"'])
  expect(second.feed).toEqual(first.feed)
})

test("Refused credentials fail upstream, not as a missing show", async () => {
  const { http } = fakeHttp((url) =>
    url.host === "accounts.spotify.com"
      ? reply(JSON.stringify({ error: "invalid_client" }), 400)
      : undefined,
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [spotifyAPI({ clientId: "id", clientSecret: "wrong" }), rss()],
  })
  const result = await Effect.runPromise(Effect.result(engine.open("spotify", showId)))
  expect(result).toMatchObject({ failure: { _tag: "UpstreamError" } })
})

// A real embed page for show ${showId}, trimmed to its __NEXT_DATA__ without session details.
const embedPage = await Bun.file(
  new URL("fixtures/spotify-embed-show.html", import.meta.url),
).text()
const latest = "3ygBhGgZvZwqXZoIPOC8pm"
const latestFromAPI = {
  id: latest,
  name: "Jensen Grilled, Nvidia Under Fire, Encryption Panic, Warren Buffett's Legacy",
  description: "Show notes",
  release_date: "2026-12-05",
  duration_ms: 5199744,
  explicit: false,
  language: "en",
  images: [{ url: "https://i.scdn.co/image/ab6765630000ba8a1b754509d41ed1fdcb884ede" }],
}
// What the Web API says about the same show, for comparison.
const allIn = {
  id: showId,
  name: "All-In with Chamath, Jason, Sacks & Friedberg",
  images: [
    { url: "https://i.scdn.co/image/ab6765630000ba8af662927adc2c9d6505e05b51" },
    { url: "https://i.scdn.co/image/ab67656300005f1ff662927adc2c9d6505e05b51" },
  ],
}
const older = { ...episode, id: "2Ygvem599PTPNf2H8xHU6y", release_date: "2026-11-28" }

/** The Web API and the embed page, with the API working until `api` says otherwise. */
function backends(plugins: "api" | "embed" | "fallback" = "fallback") {
  const state = {
    api: "up" as "up" | "down" | "limited",
    embed: embedPage,
    etag: '"v1"',
    episodes: [latestFromAPI, older] as unknown[],
  }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.host === "accounts.spotify.com")
      return reply(JSON.stringify({ access_token: "token", expires_in: 3600 }))
    if (url.host === "open.spotify.com") {
      expect(request.headers["user-agent"]).toStartWith("Mozilla/5.0")
      if (url.pathname === `/embed/show/${showId}` || url.pathname === `/embed/episode/${latest}`)
        return reply(state.embed)
      return undefined
    }
    if (state.api === "down") return reply("", 503)
    if (state.api === "limited") return reply("", 429, { "retry-after": "60" })
    if (url.pathname === `/v1/shows/${showId}`) return reply(JSON.stringify(allIn))
    if (url.pathname === `/v1/shows/${showId}/episodes`) {
      if (request.headers["if-none-match"] === state.etag) return reply("", 304)
      return reply(JSON.stringify({ items: state.episodes }), 200, { etag: state.etag })
    }
    return undefined
  })
  const api = spotifyAPI({ clientId: "id", clientSecret: "secret" })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [
      plugins === "api"
        ? api
        : plugins === "embed"
          ? spotifyEmbed()
          : fallback([api, spotifyEmbed()]),
      rss(),
    ],
  })
  const embedRequests = () => requests.filter((request) => request.includes("/embed/")).length
  return { state, engine, requests, embedRequests }
}

test("The embed page gives a show's name and artwork, and its newest episode without a preview", async () => {
  const { engine } = backends("embed")
  const source = await Effect.runPromise(engine.open("spotify", showId))
  expect(source).toMatchObject({
    name: "All-In with Chamath, Jason, Sacks & Friedberg",
    image: "https://i.scdn.co/image/ab6765630000ba8af662927adc2c9d6505e05b51",
    url: `https://open.spotify.com/show/${showId}`,
  })
  expect(source.items).toEqual([
    {
      key: `spotify:${latest}`,
      url: `https://open.spotify.com/episode/${latest}`,
      title: "Jensen Grilled, Nvidia Under Fire, Encryption Panic, Warren Buffett's Legacy",
      description: "",
      author: "All-In with Chamath, Jason, Sacks & Friedberg",
      publishedAt: Date.UTC(2026, 11, 5),
      duration: 5199744,
      image: "https://i.scdn.co/image/ab6765630000ba8a1b754509d41ed1fdcb884ede",
      kind: "episode",
      metadata: { spotify: { episodeId: latest, explicit: false } },
    },
  ])
})

test("Episode links resolve to their show through the episode's embed page", async () => {
  const { engine, requests } = backends("embed")
  expect(
    await Effect.runPromise(engine.locate(`https://open.spotify.com/episode/${latest}?si=x`)),
  ).toBe(`spotify/${showId}`)
  expect(requests).toContain(`GET https://open.spotify.com/embed/episode/${latest}`)
})

test("Both backends give the same episode the same item, apart from what the embed lacks", async () => {
  const fromAPI = await Effect.runPromise(backends("api").engine.open("spotify", showId))
  const fromEmbed = await Effect.runPromise(backends("embed").engine.open("spotify", showId))
  const { description, language, ...rest } = fromAPI.items.find(
    (item) => item.key === `spotify:${latest}`,
  )!
  expect([description, language]).toEqual(["Show notes", "en"])
  expect(fromEmbed.items).toEqual([{ ...rest, description: "" }])
  expect(fromEmbed.image).toBe(fromAPI.image)
})

test("The embed runs only when the Web API fails, and keeps what the API said", async () => {
  const { engine, state, embedRequests } = backends()
  const first = await Effect.runPromise(engine.open("spotify", showId))
  expect(first.items.map((item) => item.key)).toEqual([`spotify:${latest}`, `spotify:${older.id}`])
  // Unchanged episodes come back as 304, which is an answer: the embed doesn't run.
  const unchanged = await Effect.runPromise(engine.refresh(first))
  expect(unchanged.items).toEqual(first.items)
  expect(embedRequests()).toBe(0)

  state.api = "down"
  const known = await Effect.runPromise(engine.refresh(unchanged))
  expect(embedRequests()).toBe(1)
  expect(known.items).toEqual(first.items)
  expect(known.validators).toEqual(first.validators)
})

test("A new episode from the embed joins the episodes the feed kept", async () => {
  const { engine, state, requests, embedRequests } = backends()
  state.episodes = [older]
  const first = await Effect.runPromise(engine.open("spotify", showId))
  state.api = "limited"
  const next = await Effect.runPromise(engine.refresh(first))
  expect(next.items.map((item) => [item.key, item.description])).toEqual([
    [`spotify:${latest}`, ""],
    [`spotify:${older.id}`, "Notes"],
  ])
  // The rate-limited API waits out its cooldown; the embed answers meanwhile.
  const asked = requests.filter((request) => request.includes("api.spotify.com")).length
  await Effect.runPromise(engine.refresh(next))
  expect(embedRequests()).toBe(2)
  expect(requests.filter((request) => request.includes("api.spotify.com"))).toHaveLength(asked)
})

test("A show with only the embed starts its feed with the newest episode", async () => {
  const { engine, state } = backends()
  state.api = "down"
  const source = await Effect.runPromise(engine.open("spotify", showId))
  expect(source.items.map((item) => item.key)).toEqual([`spotify:${latest}`])
})

test("A show whose newest episode is its trailer gets no item from the embed", async () => {
  const { engine, state } = backends("embed")
  state.embed = embedPage.replace('"isTrailer":false', '"isTrailer":true')
  const source = await Effect.runPromise(engine.open("spotify", showId))
  expect(source.items).toEqual([])
})

const failureOf = async (page: string) => {
  const { engine, state } = backends("embed")
  state.embed = page
  const result = await Effect.runPromise(Effect.result(engine.open("spotify", showId)))
  return result._tag === "Failure" ? result.failure : undefined
}

test("A changed or missing embed page fails upstream, so a fallback can move on", async () => {
  expect(await failureOf("<html><body>Spotify</body></html>")).toMatchObject({
    _tag: "UpstreamError",
    message: "Spotify's embed page changed",
  })
  expect(await failureOf(embedPage.replace('"type":"episode"', '"type":"show"'))).toMatchObject({
    _tag: "UpstreamError",
    message: "Spotify's embed page has no episode",
  })
  // What Spotify answers, with a 200, for a show it doesn't have or can't show right now.
  const unavailable = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { status: 500, title: "Page not available" } },
  })}</script>`
  expect(await failureOf(unavailable)).toMatchObject({
    _tag: "UpstreamError",
    message: "Spotify's embed page is not available (500)",
  })
  const missing = unavailable.replace("500", "404")
  expect(await failureOf(missing)).toMatchObject({ _tag: "NotFound" })
})

test("An embed page with another show's episode fails", async () => {
  const other = embedPage.replace(`spotify:show:${showId}`, "spotify:show:4rOoJ6Egrf8K2IrywzwOMk")
  expect(await failureOf(other)).toMatchObject({ _tag: "UpstreamError" })
})

test("The fallback reports the embed's failure when both backends fail", async () => {
  const { engine, state } = backends()
  state.api = "down"
  state.embed = "<html></html>"
  const result = await Effect.runPromise(Effect.result(engine.open("spotify", showId)))
  expect(result).toMatchObject({ failure: { message: "Spotify's embed page changed" } })
})
