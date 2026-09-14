import { expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { FeedDocument, filter, Http } from "@feedbrew/core"
import type { JsonObject } from "@feedbrew/core"
import { apiKey } from "@feedbrew/auth/api-key"
import { hideLiveStreams, youtubeAPI } from "@feedbrew/plugin/youtube"
import { json } from "@feedbrew/plugin/json"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"

test("live metadata refreshes despite unchanged playlist ETags; duration filtering and replay policy compose", async () => {
  const channel = "UCHnyfMqiRRG1u-2MsSQLbXA"
  let now = Date.UTC(2026, 8, 14)
  let ended = false
  let failure = false
  let detailCalls = 0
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
  const response = (body: JsonObject, status = 200) =>
    Effect.succeed({
      status,
      headers: { etag: "unchanged" },
      text: JSON.stringify(body),
    })
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "secret" }),
    clock,
    http: Layer.succeed(Http, {
      get: (value, headers) => {
        const url = new URL(value)
        expect(headers?.["if-none-match"]).toBeUndefined()
        if (
          url.pathname.endsWith("/playlistItems") &&
          url.searchParams.get("playlistId") !== "uploads"
        )
          return response({ items: [] }, 404)
        if (url.pathname.endsWith("/channels"))
          return response({
            items: [
              {
                id: channel,
                snippet: { title: "Example" },
                contentDetails: { relatedPlaylists: { uploads: "uploads" } },
              },
            ],
          })
        if (url.pathname.endsWith("/playlistItems"))
          return response({
            items: ["ordinary", "stream", "brief"].map((id) => ({
              snippet: { title: id, description: "", publishedAt: "2026-09-01T00:00:00Z" },
              contentDetails: { videoId: id },
            })),
          })
        expect(url.pathname).toBe("/youtube/v3/videos")
        detailCalls++
        if (failure) return response({}, 503)
        return response({
          items: [
            {
              id: "ordinary",
              snippet: { liveBroadcastContent: "none" },
              contentDetails: { duration: "PT20M" },
            },
            {
              id: "brief",
              snippet: { liveBroadcastContent: "none" },
              contentDetails: { duration: "PT1M" },
            },
            {
              id: "stream",
              snippet: { liveBroadcastContent: ended ? "none" : "live" },
              contentDetails: { duration: ended ? "PT30M" : "PT0S" },
              liveStreamingDetails: ended
                ? { actualStartTime: "2026-09-14T00:00:00Z", actualEndTime: "2026-09-14T00:30:00Z" }
                : { actualStartTime: "2026-09-14T00:00:00Z" },
            },
          ],
        })
      },
    }),
    plugins: [
      youtubeAPI({ apiKey: "secret" }),
      hideLiveStreams({ replays: "keep" }),
      filter((item) => item.duration != null && item.duration >= 10 * 60_000),
      json(),
    ],
  })
  try {
    const source = await feed.api.createUrl(
      { subject: "admin", role: "admin" },
      { url: `https://www.youtube.com/channel/${channel}` },
    )
    const read = async () => {
      const result = await feed.handler(
        new Request(`https://feedbrew.test/f/${source.id}/feed.json`),
      )
      expect(result.status).toBe(200)
      return Schema.decodeUnknownSync(FeedDocument)(await result.json())
    }
    const first = await read()
    expect(first.items.map((item) => item.title)).toEqual(["ordinary"])
    expect(first.items[0]?.duration).toBe(1_200_000)
    ended = true
    now += 1_000
    expect((await read()).items).toEqual(first.items)
    expect(detailCalls).toBe(1)
    now += 901_000
    const finished = await read()
    expect(finished.items.map((item) => item.title)).toEqual(["ordinary", "stream"])
    expect(finished.items[0]?.id).toBe(first.items[0]?.id)
    expect(finished.items[0]?.publishedAt).toBe(first.items[0]?.publishedAt)
    expect(finished.items[1]?.duration).toBe(1_800_000)
    expect(detailCalls).toBe(2)
    failure = true
    now += 901_000
    expect(await read()).toEqual(finished)
  } finally {
    await feed.dispose()
  }
})
