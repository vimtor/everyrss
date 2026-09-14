import { expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { FeedDocument, Http } from "@feedbrew/core"
import { apiKey } from "@feedbrew/auth/api-key"
import { fallback } from "@feedbrew/plugin/fallback"
import { hideLiveStreams, youtubeAPI, youtubeRSS } from "@feedbrew/plugin/youtube"
import { json } from "@feedbrew/plugin/json"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"

test("API recovery removes unavailable retained RSS entries only after a complete successful refresh", async () => {
  const channel = "UCtWRziN1TPVjsKNm9fC8hQA"
  const gone = "_phB6JQykuk"
  const kept = "NPXVNtdA9F4"
  let phase = "rss"
  let now = Date.UTC(2026, 8, 14)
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
  const reply = (text: string, status = 200) => Effect.succeed({ status, headers: {}, text })
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/"><title>EcoreLoL</title>${[
    gone,
    kept,
  ]
    .map(
      (id) => `<entry>
    <yt:videoId>${id}</yt:videoId><title>${id}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/>
    <published>2026-09-11T00:00:00Z</published><updated>2026-09-11T00:00:00Z</updated>
    <author><name>EcoreLoL</name></author><media:group><media:description>Video</media:description></media:group>
  </entry>`,
    )
    .join("")}</feed>`
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "secret" }),
    clock,
    http: Layer.succeed(Http, {
      get: (value) => {
        const url = new URL(value)
        if (url.hostname === "www.youtube.com") {
          if (phase !== "rss") return reply("Unavailable", 503)
          return reply(
            url.pathname === "/feeds/videos.xml"
              ? atom
              : '<meta property="og:image" content="https://example.com/logo">',
          )
        }
        if (phase === "rss") return reply("Unavailable", 503)
        if (
          url.pathname.endsWith("/playlistItems") &&
          url.searchParams.get("playlistId") !== "uploads"
        )
          return reply("Missing generated playlist", 404)
        if (url.pathname.endsWith("/channels"))
          return reply(
            JSON.stringify({
              items: [
                {
                  id: channel,
                  snippet: { title: "EcoreLoL" },
                  contentDetails: { relatedPlaylists: { uploads: "uploads" } },
                },
              ],
            }),
          )
        if (url.pathname.endsWith("/playlistItems"))
          return reply(
            JSON.stringify({
              items: [
                {
                  snippet: {
                    title: kept,
                    description: "Video",
                    publishedAt: "2026-09-11T00:00:00Z",
                  },
                  contentDetails: { videoId: kept },
                },
              ],
            }),
          )
        expect(url.pathname).toBe("/youtube/v3/videos")
        expect(url.searchParams.get("id")?.split(",")).toEqual([kept, gone])
        if (phase === "failure") return reply("Unavailable", 503)
        return reply(
          JSON.stringify({
            items: [
              {
                id: kept,
                snippet: { liveBroadcastContent: "none" },
                contentDetails: { duration: "PT18M33S" },
              },
            ],
          }),
        )
      },
    }),
    plugins: [
      fallback([youtubeAPI({ apiKey: "secret" }), youtubeRSS()]),
      hideLiveStreams(),
      json(),
    ],
  })
  try {
    const source = await feed.api.createUrl(
      { subject: "admin", role: "admin" },
      { url: `https://www.youtube.com/channel/${channel}` },
    )
    const read = async () => {
      const response = await feed.handler(
        new Request(`https://feedbrew.test/f/${source.id}/feed.json`),
      )
      expect(response.status).toBe(200)
      return Schema.decodeUnknownSync(FeedDocument)(await response.json())
    }
    const first = await read()
    expect(first.items).toHaveLength(2)
    expect(first.items.every((item) => item.duration === null)).toBe(true)
    phase = "failure"
    now += 31_000
    expect(await read()).toEqual(first)
    phase = "api"
    now += 31_000
    const updated = await read()
    expect(updated.items).toHaveLength(1)
    expect(updated.items[0]?.upstreamKey).toBe(`youtube:${kept}`)
    expect(updated.items[0]?.duration).toBe(1_113_000)
    expect(updated.items[0]?.id).toBe(
      first.items.find((item) => item.upstreamKey === `youtube:${kept}`)?.id,
    )
  } finally {
    await feed.dispose()
  }
})
