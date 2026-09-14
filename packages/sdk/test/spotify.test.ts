import { expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { FeedDocument, Http, UrlInfo, UpstreamError } from "@feedbrew/core"
import type { JsonObject } from "@feedbrew/core"
import { apiKey } from "@feedbrew/auth/api-key"
import { spotifyAPI } from "@feedbrew/plugin/spotify"
import { rss } from "@feedbrew/plugin/rss"
import { matter } from "@feedbrew/plugin/matter"
import { json } from "@feedbrew/plugin/json"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"

test("Spotify shares canonical identity, content and branding across formats, retaining last-good pages", async () => {
  const show = "2IqXAVFR4e0Bmyjsdc8QzF"
  const episode = "2Ygvem599PTPNf2H8xHU6x"
  const canonical = `https://open.spotify.com/show/${show}`
  let now = Date.UTC(2026, 8, 9)
  let tokenRequests = 0
  let pages = 0
  let shows = 0
  let fail = false
  let title = "Latest episode"
  let image = "https://i.scdn.co/image/show-profile"
  const realClock = Context.get(Context.empty(), Clock.Clock)
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: () => realClock.currentTimeNanosUnsafe(),
    currentTimeNanos: realClock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => realClock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: realClock.monotonicTimeNanos,
    sleep: (duration) => realClock.sleep(duration),
  }
  const response = (value: JsonObject, status = 200) =>
    Effect.succeed({ status, headers: {}, text: JSON.stringify(value) })
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "management" }),
    clock,
    http: Layer.succeed(Http, {
      post: () => {
        tokenRequests++
        return response({ access_token: "private-token", token_type: "Bearer", expires_in: 3600 })
      },
      get: (value) => {
        const url = new URL(value)
        if (url.pathname === `/v1/shows/${show}`) {
          shows++
          return response({
            id: show,
            name: "All-In",
            images: [{ url: image, width: 640, height: 640 }],
            episodes: {
              items: [
                { images: [{ url: "https://i.scdn.co/image/episode", width: 300, height: 300 }] },
              ],
            },
          })
        }
        if (url.pathname === `/v1/episodes/${episode}`)
          return response({ id: episode, show: { id: show, name: "All-In" } })
        if (url.pathname !== `/v1/shows/${show}/episodes`)
          return Effect.fail(new UpstreamError({ message: "Unexpected HTTP request" }))
        pages++
        const offset = Number(url.searchParams.get("offset"))
        if (offset === 50 && fail) return response({}, 503)
        return response({
          offset,
          limit: 50,
          next: offset === 0 ? "next" : null,
          items: [
            {
              id: offset === 0 ? episode : "0000000000000000000002",
              name: offset === 0 ? title : "Older episode",
              description: "Notes & details",
              release_date: offset === 0 ? "2026-09-04" : "2026-09-01",
              release_date_precision: "day",
              duration_ms: 1000,
              explicit: false,
              languages: ["en"],
              is_playable: true,
              images: [{ url: "https://i.scdn.co/image/episode", width: 300, height: 300 }],
            },
          ],
        })
      },
    }),
    plugins: [
      spotifyAPI({ clientId: "client", clientSecret: "secret", market: "ES" }),
      rss(),
      matter(),
      json(),
    ],
  })
  const register = (url: string, auth = true) =>
    feed.handler(
      new Request("https://feedbrew.test/api/urls", {
        method: "POST",
        headers: auth
          ? { authorization: "Bearer management", "content-type": "application/json" }
          : { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      }),
    )
  try {
    expect((await register(canonical, false)).status).toBe(401)
    expect(tokenRequests).toBe(0)
    const created = await register(`${canonical}?si=tracking`)
    expect(created.status).toBe(200)
    const source = Schema.decodeUnknownSync(UrlInfo)(await created.json())
    const alias = await register(`https://open.spotify.com/intl-es/episode/${episode}`)
    expect(Schema.decodeUnknownSync(UrlInfo)(await alias.json()).id).toBe(source.id)
    const base = `https://feedbrew.test/f/${source.id}`
    const first = await feed.handler(new Request(`${base}/feed.json`))
    expect(first.status).toBe(200)
    const document = Schema.decodeUnknownSync(FeedDocument)(await first.json())
    expect(document.title).toBe("All-In")
    expect(document.image).toEqual({ url: "https://i.scdn.co/image/show-profile" })
    expect(document.items[0]?.image?.url).toBe("https://i.scdn.co/image/episode")
    expect(document.items.map((item) => item.title)).toEqual(["Latest episode", "Older episode"])
    expect(document.items[0]?.id).toMatch(/^[a-zA-Z0-9]{21}$/)
    expect(document.items[0]?.duration).toBe(1000)
    expect(JSON.stringify(document)).not.toContain("private-token")
    const xml = await feed.handler(new Request(`${base}/rss.xml?limit=1`))
    const body = await xml.text()
    expect(body.match(/<item>/g)).toHaveLength(1)
    expect(body).toContain(
      `<guid isPermaLink="false">https://open.spotify.com/episode/${episode}</guid>`,
    )
    expect(body).toContain("<image><url>https://i.scdn.co/image/show-profile</url>")
    expect((await feed.handler(new Request(`${base}/matter.xml`))).status).toBe(200)
    expect(
      (
        await feed.handler(
          new Request(`${base}/feed.json`, {
            headers: { "if-none-match": first.headers.get("etag")! },
          }),
        )
      ).status,
    ).toBe(304)
    expect(pages).toBe(2)
    expect(shows).toBe(2)
    expect(tokenRequests).toBe(1)
    now += 901_000
    fail = true
    title = "Changed title"
    image = "https://i.scdn.co/image/updated-profile"
    const stale = await feed.handler(new Request(`${base}/feed.json`))
    expect(stale.status).toBe(200)
    expect(Schema.decodeUnknownSync(FeedDocument)(await stale.json())).toEqual(document)
    now += 31_000
    fail = false
    const refreshed = await feed.handler(new Request(`${base}/feed.json`))
    expect(refreshed.status).toBe(200)
    const updated = Schema.decodeUnknownSync(FeedDocument)(await refreshed.json())
    expect(updated.items[0]?.title).toBe("Changed title")
    expect(updated.image).toEqual({ url: image })
    expect(updated.items.map((item) => item.id)).toEqual(document.items.map((item) => item.id))
    expect(updated.items.map((item) => item.updatedAt)).toEqual(
      document.items.map((item) => item.updatedAt),
    )
  } finally {
    await feed.dispose()
  }
})
