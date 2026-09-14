import { expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { FeedDocument, Http } from "@feedbrew/core"
import type { JsonObject } from "@feedbrew/core"
import { apiKey } from "@feedbrew/auth/api-key"
import { hideLiveStreams, hideShorts, youtubeAPI } from "@feedbrew/plugin/youtube"
import { json } from "@feedbrew/plugin/json"
import { rss } from "@feedbrew/plugin/rss"
import { matter } from "@feedbrew/plugin/matter"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"

test("API playlist classification feeds hideShorts across formats and survives unavailable classification playlists", async () => {
  const channel = "UCtWRziN1TPVjsKNm9fC8hQA"
  const short = "Xs4HLoLfq74"
  const regular = "NPXVNtdA9F4"
  const ids = [short, regular, "unclassified", "broadcast"]
  let now = Date.UTC(2026, 8, 14)
  let classificationStatus = 200
  let videoRequests = 0
  let classificationRequests = 0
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
  const reply = (body: JsonObject, status = 200) =>
    Effect.succeed({ status, headers: {}, text: JSON.stringify(body) })
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "secret" }),
    clock,
    http: Layer.succeed(Http, {
      get: (value) => {
        const url = new URL(value)
        if (url.pathname.endsWith("/channels"))
          return reply({
            items: [
              {
                id: channel,
                snippet: {
                  title: "EcoreLoL",
                  thumbnails: { high: { url: "https://example.com/logo" } },
                },
                contentDetails: { relatedPlaylists: { uploads: "uploads" } },
              },
            ],
          })
        if (url.pathname.endsWith("/playlistItems")) {
          const playlistId = url.searchParams.get("playlistId")!
          if (playlistId === "uploads")
            return reply({
              items: ids.map((id) => ({
                snippet: { title: id, description: "Video", publishedAt: "2026-09-11T00:00:00Z" },
                contentDetails: { videoId: id },
              })),
            })
          classificationRequests++
          const members = playlistId.startsWith("UUSH") ? [short] : [regular]
          return reply(
            {
              items: members.map((id) => ({
                snippet: { playlistId },
                contentDetails: { videoId: id },
              })),
              nextPageToken: "more",
            },
            classificationStatus,
          )
        }
        expect(url.pathname).toBe("/youtube/v3/videos")
        videoRequests++
        return reply({
          items: [
            {
              id: short,
              snippet: { liveBroadcastContent: "none" },
              contentDetails: { duration: "PT58S" },
            },
            {
              id: regular,
              snippet: { liveBroadcastContent: "none" },
              contentDetails: { duration: "PT18M33S" },
            },
            {
              id: "unclassified",
              snippet: { liveBroadcastContent: "none" },
              contentDetails: { duration: "PT58S" },
            },
            {
              id: "broadcast",
              snippet: { liveBroadcastContent: "none" },
              contentDetails: { duration: "PT1H" },
              liveStreamingDetails: {
                actualStartTime: "2026-09-11T00:00:00Z",
                actualEndTime: "2026-09-11T01:00:00Z",
              },
            },
          ],
        })
      },
    }),
    plugins: [
      youtubeAPI({ apiKey: "secret" }),
      hideShorts(),
      hideLiveStreams(),
      rss(),
      matter(),
      json(),
    ],
  })
  try {
    const source = await feed.api.createUrl(
      { subject: "admin", role: "admin" },
      { url: `https://www.youtube.com/channel/${channel}` },
    )
    const base = `https://feedbrew.test/f/${source.id}`
    const read = async () => {
      const result = await feed.handler(new Request(`${base}/feed.json`))
      expect(result.status).toBe(200)
      return Schema.decodeUnknownSync(FeedDocument)(await result.json())
    }
    const first = await read()
    expect(first.items.map((item) => item.title)).toEqual([regular, "unclassified"])
    expect(first.items[0]?.metadata.youtube).toMatchObject({ kind: "video" })
    expect(first.items[1]?.metadata.youtube).toMatchObject({ kind: "unknown" })
    expect(first.items[1]?.duration).toBe(58_000)
    for (const format of ["rss.xml", "matter.xml"]) {
      const response = await feed.handler(new Request(`${base}/${format}`))
      const body = await response.text()
      expect(response.status).toBe(200)
      expect(body.match(/<item>/g)).toHaveLength(2)
      expect(body).not.toContain(short)
      expect(body).not.toContain("watch?v=broadcast")
    }
    expect(videoRequests).toBe(1)
    expect(classificationRequests).toBe(2)
    classificationStatus = 503
    now += 901_000
    expect(await read()).toEqual(first)
    classificationStatus = 404
    now += 31_000
    const recovered = await read()
    expect(recovered.items.map((item) => item.title)).toEqual([regular, "unclassified"])
    expect(recovered.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id))
  } finally {
    await feed.dispose()
  }
})
