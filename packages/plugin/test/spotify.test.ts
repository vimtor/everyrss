import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { HttpReply, JsonObject, PluginContext, Source } from "@myfeed/core"
import { spotifyAPI, spotifyFeed } from "../src/spotify.ts"

const showId = "2IqXAVFR4e0Bmyjsdc8QzF"
const episodeId = "2Ygvem599PTPNf2H8xHU6x"
const showUrl = `https://open.spotify.com/show/${showId}`
const source: Source = {
  id: "local",
  provider: "spotify",
  upstreamKey: showId,
  url: showUrl,
  name: "All-In",
  createdAt: 0,
  updatedAt: 0,
}
const episode = {
  id: episodeId,
  name: "Episode & news",
  description: "Notes",
  release_date: "2026-09-04",
  release_date_precision: "day",
  duration_ms: 1000,
  explicit: false,
  languages: ["en"],
  is_playable: true,
  images: [{ url: "https://i.scdn.co/image/episode", width: null, height: null }],
}
const reply = (
  value: JsonObject,
  status = 200,
  headers: Record<string, string> = {},
): HttpReply => ({
  status,
  headers,
  text: JSON.stringify(value),
})
const emptyState = { etag: undefined, lastModified: undefined }

function fixture() {
  const calls: string[] = []
  const state = {
    now: 0,
    tokens: 0,
    calls,
    reject: false,
    alwaysReject: false,
    secondStatus: 200,
    date: "2026-09-04",
    precision: "day",
  }
  const context: PluginContext = {
    now: Effect.sync(() => state.now),
    http: {
      post: (url, body, headers) =>
        Effect.sync(() => {
          expect(url).toBe("https://accounts.spotify.com/api/token")
          expect(body).toBe("grant_type=client_credentials")
          expect(headers?.authorization).toBe(`Basic ${btoa("client:secret")}`)
          expect(headers?.["content-type"]).toBe("application/x-www-form-urlencoded")
          return reply({
            access_token: `token${++state.tokens}`,
            token_type: "Bearer",
            expires_in: 3600,
          })
        }),
      get: (value, headers) =>
        Effect.sync(() => {
          state.calls.push(value)
          const url = new URL(value)
          expect(url.origin).toBe("https://api.spotify.com")
          expect(url.searchParams.get("market")).toBe("ES")
          expect(headers?.authorization).toBe(`Bearer token${state.tokens}`)
          if (state.reject || state.alwaysReject) {
            state.reject = false
            return reply({}, 401)
          }
          if (url.pathname === `/v1/shows/${showId}`) return reply({ id: showId, name: "All-In" })
          if (url.pathname === `/v1/episodes/${episodeId}`)
            return reply({ id: episodeId, show: { id: showId, name: "All-In" } })
          expect(url.pathname).toBe(`/v1/shows/${showId}/episodes`)
          const offset = Number(url.searchParams.get("offset"))
          if (offset === 50 && state.secondStatus !== 200)
            return reply({}, state.secondStatus, { "retry-after": "12" })
          return reply({
            offset,
            limit: 50,
            // The next URL is never followed with a bearer token; offsets use our fixed API origin.
            next: offset === 0 ? "https://untrusted.example/next" : null,
            items:
              offset === 0
                ? [
                    {
                      ...episode,
                      release_date: state.date,
                      release_date_precision: state.precision,
                    },
                    null,
                    { ...episode, is_playable: false },
                  ]
                : [
                    {
                      ...episode,
                      id: "0000000000000000000002",
                      release_date: "2025-01-01",
                      description: "x".repeat(11000),
                      images: [],
                    },
                  ],
          })
        }),
    },
  }
  const plugin = spotifyAPI({ clientId: "client", clientSecret: "secret", market: "ES" })
  return { state, context, plugin, backend: plugin.sources[0].backends[0] }
}

test("Spotify canonicalizes show and episode links, coalesces token requests, and renews tokens", async () => {
  const { state, context, backend, plugin } = fixture()
  const urls = [
    showUrl,
    `https://open.spotify.com/intl-es/show/${showId}?si=tracking`,
    `https://open.spotify.com/episode/${episodeId}`,
  ]
  const resolved = await Effect.runPromise(
    Effect.forEach(urls, (url) => backend.resolve(new URL(url), context), {
      concurrency: "unbounded",
    }),
  )
  expect(resolved).toEqual(urls.map(() => ({ upstreamKey: showId, name: "All-In", url: showUrl })))
  expect(state.tokens).toBe(1)
  state.now = 3_580_000
  await Effect.runPromise(backend.resolve(new URL(showUrl), context))
  expect(state.tokens).toBe(2)
  state.reject = true
  await Effect.runPromise(backend.resolve(new URL(showUrl), context))
  expect(state.tokens).toBe(3)
  state.alwaysReject = true
  const start = state.calls.length
  await expect(Effect.runPromise(backend.resolve(new URL(showUrl), context))).rejects.toThrow(
    "Spotify denied API access",
  )
  expect(state.calls.length - start).toBe(2)
  expect(plugin.version).not.toContain("secret")
  expect(plugin.version).not.toBe(
    spotifyAPI({ clientId: "client", clientSecret: "secret", market: "US" }).version,
  )
})

test("Spotify rejects unsupported URLs before token exchange", async () => {
  const { backend, context, state } = fixture()
  for (const url of [
    "https://open.spotify.com/show/bad",
    `${showUrl}/extra`,
    `http://open.spotify.com/show/${showId}`,
    `https://open.spotify.com.evil/show/${showId}`,
    `https://user:password@open.spotify.com/show/${showId}`,
    `https://open.spotify.com/track/${episodeId}`,
  ]) {
    await expect(Effect.runPromise(backend.resolve(new URL(url), context))).rejects.toThrow(
      "Use a Spotify show or episode URL",
    )
  }
  expect(state.tokens).toBe(0)
  expect(() => spotifyAPI({ clientId: "", clientSecret: "do-not-expose" })).toThrow(
    "Spotify requires",
  )
})

test("Spotify retrieves two pages, skips unavailable items, and preserves date precision", async () => {
  const { backend, context, state } = fixture()
  const result = await Effect.runPromise(backend.fetch(source, emptyState, context))
  expect(result.items).toHaveLength(2)
  expect(result.items?.[0]).toMatchObject({
    upstreamKey: `spotify:${episodeId}`,
    sourceId: "local",
    author: "All-In",
    url: `https://open.spotify.com/episode/${episodeId}`,
    publishedAt: Date.UTC(2026, 8, 4),
    updatedAt: Date.UTC(2026, 8, 4),
    image: { url: "https://i.scdn.co/image/episode", width: 0, height: 0 },
    metadata: { spotify: { showId, episodeId, releaseDatePrecision: "day", durationMs: 1000 } },
  })
  expect(result.items?.[1]?.description).toHaveLength(10000)
  expect(result.items?.[1]?.image).toBeUndefined()
  expect(state.calls).toHaveLength(2)
  for (const [precision, date] of [
    ["year", "2024"],
    ["month", "2024-01"],
  ]) {
    state.precision = precision!
    state.date = date!
    const partial = await Effect.runPromise(backend.fetch(source, emptyState, context))
    expect(partial.items?.[0]?.publishedAt).toBe(Date.UTC(2024, 0, 1))
  }
  state.precision = "day"
  state.date = "2026-02-30"
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "invalid release date",
  )
})

test("Spotify fails an entire refresh on page failure and exposes retry delay", async () => {
  const { backend, context, state } = fixture()
  state.secondStatus = 429
  const failure = await Effect.runPromise(
    backend.fetch(source, emptyState, context).pipe(Effect.flip),
  )
  expect(failure).toMatchObject({ _tag: "RateLimited", retryAfter: 12000 })
  state.secondStatus = 500
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "Spotify returned 500",
  )
})

test("Spotify token failures are redacted, not cached, and read-only HTTP adapters fail explicitly", async () => {
  const { backend, context, state } = fixture()
  let calls = 0
  const http = {
    ...context.http,
    post: () =>
      Effect.sync(() => {
        calls++
        return reply({ error: "secret-do-not-expose" }, calls === 1 ? 400 : 200)
      }),
  }
  const custom = { ...context, http }
  await expect(Effect.runPromise(backend.resolve(new URL(showUrl), custom))).rejects.toThrow(
    "Spotify rejected the client credentials",
  )
  await expect(Effect.runPromise(backend.resolve(new URL(showUrl), custom))).rejects.toThrow(
    "invalid access token response",
  )
  expect(calls).toBe(2)
  expect(state.calls).toHaveLength(0)
  await expect(
    Effect.runPromise(
      backend.resolve(new URL(showUrl), {
        ...context,
        http: { get: (url, headers) => context.http.get(url, headers) },
      }),
    ),
  ).rejects.toThrow("POST support")
})

test("Spotify brands empty individual feeds through public oEmbed without credentials", async () => {
  const document = {
    id: "local",
    title: "All-In",
    description: "Episodes",
    link: showUrl,
    items: [],
  }
  const transform = spotifyFeed().feedTransforms[0]
  const context: PluginContext = {
    now: Effect.succeed(0),
    http: {
      get: (url, headers) => {
        expect(url).toBe(`https://open.spotify.com/oembed?url=${encodeURIComponent(showUrl)}`)
        expect(headers).toBeUndefined()
        return Effect.succeed(
          reply({ title: "All-In", thumbnail_url: "https://i.scdn.co/image/show" }),
        )
      },
    },
  }
  const result = await Effect.runPromise(transform.apply(document, context))
  expect(result.image).toEqual({ url: "https://i.scdn.co/image/show" })
  expect(document).not.toHaveProperty("image")
  const invalid = {
    ...context,
    http: {
      get: () =>
        Effect.succeed(reply({ title: "All-In", thumbnail_url: "http://bad.example/image" })),
    },
  }
  await expect(Effect.runPromise(transform.apply(document, invalid))).rejects.toThrow(
    "invalid show artwork URL",
  )
})
