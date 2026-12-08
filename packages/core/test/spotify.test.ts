import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { spotifyAPI } from "../src/spotify.ts"
import { memoryStore } from "../src/store-core.ts"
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
