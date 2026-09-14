import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { Item, JsonObject, PluginContext, Source } from "@feedbrew/core"
import { youtubeAPI } from "../src/youtube.ts"

const source: Source = {
  id: "source",
  provider: "youtube",
  upstreamKey: "UCHnyfMqiRRG1u-2MsSQLbXA",
  url: "https://www.youtube.com/channel/UCHnyfMqiRRG1u-2MsSQLbXA",
  name: "Example",
  createdAt: 0,
  updatedAt: 0,
}
const emptyState = { etag: undefined, lastModified: undefined }
const ordinary = (id: string, duration = "PT15M33S") => ({
  id,
  snippet: { liveBroadcastContent: "none" },
  contentDetails: { duration },
})

function fixture(
  ids: readonly string[],
  videos: readonly (JsonObject & { readonly id: string })[],
) {
  const batches: string[][] = []
  const shortIds: string[] = []
  const videoIds: string[] = []
  const classificationRequests: string[] = []
  const state = {
    videos,
    status: 200,
    now: Date.UTC(2026, 8, 14),
    detailCalls: 0,
    batches,
    filterBatches: false,
    failBatch: -1,
    shortIds,
    videoIds,
    shortStatus: 404,
    videoStatus: 404,
    wrongPlaylist: false,
    classificationRequests,
  }
  const context: PluginContext = {
    now: Effect.sync(() => state.now),
    http: {
      get: (value, headers) => {
        const url = new URL(value)
        expect(url.origin).toBe("https://www.googleapis.com")
        expect(url.searchParams.get("key")).toBe("secret")
        expect(headers?.["if-none-match"]).toBeUndefined()
        const playlistId = url.searchParams.get("playlistId")
        if (url.pathname.endsWith("/playlistItems") && playlistId !== "uploads") {
          expect(url.searchParams.get("maxResults")).toBe("50")
          expect(playlistId).toMatch(/^UU(SH|LF)/)
          state.classificationRequests.push(playlistId!)
          const shorts = playlistId!.startsWith("UUSH")
          return Effect.succeed({
            status: shorts ? state.shortStatus : state.videoStatus,
            headers: { "retry-after": "12" },
            text: JSON.stringify({
              items: (shorts ? state.shortIds : state.videoIds).map((id) => ({
                snippet: { playlistId: state.wrongPlaylist ? "wrong" : playlistId },
                contentDetails: { videoId: id },
              })),
              nextPageToken: "more-classification-items",
            }),
          })
        }
        let body: JsonObject
        if (url.pathname.endsWith("/channels"))
          body = {
            items: [
              {
                id: source.upstreamKey,
                snippet: { title: source.name },
                contentDetails: { relatedPlaylists: { uploads: "uploads" } },
              },
            ],
          }
        else if (url.pathname.endsWith("/playlistItems"))
          body = {
            items: ids.map((id) => ({
              snippet: { title: id, description: "", publishedAt: "2026-09-01T00:00:00Z" },
              contentDetails: { videoId: id },
            })),
          }
        else {
          expect(url.pathname).toBe("/youtube/v3/videos")
          expect(url.searchParams.get("part")).toBe("snippet,contentDetails,liveStreamingDetails")
          const batch = url.searchParams.get("id")!.split(",")
          expect(batch.length).toBeLessThanOrEqual(50)
          state.batches.push(batch)
          state.detailCalls++
          return Effect.succeed({
            status: state.detailCalls === state.failBatch ? 503 : state.status,
            headers: { "retry-after": "12" },
            text: JSON.stringify({
              items: state.filterBatches
                ? state.videos.filter((video) => batch.includes(video.id))
                : state.videos,
            }),
          })
        }
        return Effect.succeed({
          status: 200,
          headers: { etag: "unchanged-playlist" },
          text: JSON.stringify(body),
        })
      },
    },
  }
  const backend = youtubeAPI({ apiKey: "secret" }).sources[0].backends[0]
  return { state, context, backend }
}

test("YouTube batches metadata by ID, recognizes ended broadcasts and preserves unknowns", async () => {
  const { backend, context, state } = fixture(
    ["normal", "upcoming", "live", "ended", "missing", "partial"],
    [
      {
        ...ordinary("ended", "PT2H"),
        liveStreamingDetails: {
          actualStartTime: "2026-09-01T00:00:00Z",
          actualEndTime: "2026-09-01T02:00:00Z",
        },
      },
      ordinary("normal"),
      {
        id: "upcoming",
        snippet: { liveBroadcastContent: "upcoming" },
        contentDetails: { duration: "PT0S" },
      },
      {
        id: "live",
        snippet: { liveBroadcastContent: "live" },
        contentDetails: { duration: "PT1H" },
      },
      { id: "partial" },
    ],
  )
  const result = await Effect.runPromise(backend.fetch(source, emptyState, context))
  expect(
    result.items?.map((item) => ({
      id: item.upstreamKey,
      duration: item.duration,
      status: item.metadata.youtube,
    })),
  ).toEqual(
    (
      [
        ["normal", 933_000, "none"],
        ["upcoming", null, "upcoming"],
        ["live", null, "live"],
        ["ended", 7_200_000, "ended"],
        ["partial", null, "unknown"],
      ] as const
    ).map(([id, duration, liveStatus]) => ({
      id: `youtube:${id}`,
      duration,
      status: {
        videoId: id,
        channelId: source.upstreamKey,
        kind: "unknown",
        liveStatus,
      },
    })),
  )
  expect(state.detailCalls).toBe(1)
  expect(state.batches[0]).toEqual(["normal", "upcoming", "live", "ended", "missing", "partial"])
  expect(result.removed).toEqual(["youtube:missing"])
  state.videos = [ordinary("live", "PT1H"), { ...ordinary("ended"), liveStreamingDetails: {} }]
  state.now += 901_000
  const refreshed = await Effect.runPromise(
    backend.fetch(source, { etag: "unchanged-playlist", lastModified: undefined }, context),
  )
  expect(state.detailCalls).toBe(2)
  expect(refreshed.items?.find((item) => item.upstreamKey === "youtube:live")?.duration).toBe(
    3_600_000,
  )
  expect(
    refreshed.items?.find((item) => item.upstreamKey === "youtube:ended")?.metadata.youtube,
  ).toMatchObject({ liveStatus: "unknown" })
})

test.each([
  ["PT0S", 0],
  ["PT1H2M3S", 3_723_000],
  ["P2DT3H4M5S", 183_845_000],
  ["PT0.123S", 123],
])("YouTube converts duration %s to %i milliseconds", async (duration, expected) => {
  const { backend, context } = fixture(["video"], [ordinary("video", String(duration))])
  const result = await Effect.runPromise(backend.fetch(source, emptyState, context))
  expect(result.items?.[0]?.duration).toBe(expected)
})

test.each(["P", "PT", "P1DT", "PT-1S", "P1Y", "PT99999999999999999H", "invalid"])(
  "YouTube rejects invalid duration %s",
  async (duration) => {
    const { backend, context } = fixture(["video"], [ordinary("video", duration)])
    await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
      "invalid duration",
    )
  },
)

test("YouTube rejects partial failures and inconsistent video identities", async () => {
  const { backend, context, state } = fixture(["video"], [ordinary("video")])
  state.status = 429
  expect(
    await Effect.runPromise(backend.fetch(source, emptyState, context).pipe(Effect.flip)),
  ).toMatchObject({ _tag: "RateLimited", retryAfter: 12000 })
  state.status = 503
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "YouTube returned 503",
  )
  state.status = 200
  for (const videos of [[ordinary("other")], [ordinary("video"), ordinary("video")]]) {
    state.videos = videos
    await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
      "unexpected video identities",
    )
  }
  state.videos = [
    {
      ...ordinary("video"),
      liveStreamingDetails: {
        actualStartTime: "2026-09-02T00:00:00Z",
        actualEndTime: "2026-09-01T00:00:00Z",
      },
    },
  ]
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "invalid broadcast times",
  )
})

test("YouTube handles the 50-video batch boundary and skips video requests for empty channels", async () => {
  const ids = Array.from({ length: 50 }, (_, index) => `video${index}`)
  const { backend, context, state } = fixture(
    ids,
    ids.map((id) => ordinary(id)),
  )
  expect((await Effect.runPromise(backend.fetch(source, emptyState, context))).items).toHaveLength(
    50,
  )
  expect(state.detailCalls).toBe(1)
  const empty = fixture([], [])
  expect(
    (await Effect.runPromise(empty.backend.fetch(source, emptyState, empty.context))).items,
  ).toEqual([])
  expect(empty.state.detailCalls).toBe(0)
  expect(empty.state.classificationRequests).toEqual([])
})

const retainedItem = (id: string, updatedAt: number): Item => ({
  id: `local-${id}`,
  sourceId: source.id,
  upstreamKey: `youtube:${id}`,
  url: `https://www.youtube.com/watch?v=${id}`,
  title: id,
  description: "",
  author: source.name,
  publishedAt: 1,
  updatedAt,
  duration: null,
  metadata: { youtube: { videoId: id, channelId: source.upstreamKey, kind: "video" } },
})

test("YouTube rechecks retained RSS videos and removes only confirmed unavailable IDs", async () => {
  const { backend, context, state } = fixture(
    ["latest", "unavailable"],
    [
      ordinary("latest"),
      {
        ...ordinary("archived"),
        liveStreamingDetails: {
          actualStartTime: "2026-09-01T00:00:00Z",
          actualEndTime: "2026-09-01T02:00:00Z",
        },
      },
    ],
  )
  const result = await Effect.runPromise(
    backend.fetch(
      source,
      {
        ...emptyState,
        items: [retainedItem("archived", 1), retainedItem("deleted", 2)],
      },
      context,
    ),
  )
  expect(state.batches).toEqual([["latest", "unavailable", "archived", "deleted"]])
  expect(result.removed).toEqual(["youtube:unavailable", "youtube:deleted"])
  expect(result.items?.map((item) => item.upstreamKey)).toEqual([
    "youtube:latest",
    "youtube:archived",
  ])
  const archived = result.items?.find((item) => item.upstreamKey === "youtube:archived")
  expect(archived).not.toHaveProperty("id")
  expect(archived).toMatchObject({
    publishedAt: 1,
    duration: 933_000,
    metadata: { youtube: { kind: "video", liveStatus: "ended" } },
  })
})

test("YouTube bounds archive checks and aborts the whole refresh when either batch fails", async () => {
  const ids = Array.from({ length: 50 }, (_, index) => `video${index}`)
  const { backend, context, state } = fixture(
    ids,
    ids.map((id) => ordinary(id)),
  )
  state.filterBatches = true
  const archived = Array.from({ length: 51 }, (_, index) => retainedItem(`old${index}`, index))
  const result = await Effect.runPromise(
    backend.fetch(source, { ...emptyState, items: [...archived].reverse() }, context),
  )
  expect(state.batches.map((batch) => batch.length)).toEqual([50, 50])
  expect(result.removed).toHaveLength(50)
  expect(result.removed).not.toContain("youtube:old50")
  state.detailCalls = 0
  state.failBatch = 2
  await expect(
    Effect.runPromise(backend.fetch(source, { ...emptyState, items: archived }, context)),
  ).rejects.toThrow("YouTube returned 503")
})

test("YouTube classifies positive playlist membership without guessing from duration or page absence", async () => {
  const ids = ["short", "regular", "unlisted", "overlap"]
  const { backend, context, state } = fixture(
    ids,
    ids.map((id) => ordinary(id, "PT58S")),
  )
  state.shortStatus = 200
  state.videoStatus = 200
  state.shortIds = ["short", "overlap"]
  state.videoIds = ["regular", "overlap"]
  const result = await Effect.runPromise(backend.fetch(source, emptyState, context))
  expect(result.items?.map((item) => item.metadata.youtube)).toEqual(
    (
      [
        ["short", "short"],
        ["regular", "video"],
        ["unlisted", "unknown"],
        ["overlap", "short"],
      ] as const
    ).map(([videoId, kind]) => ({
      videoId,
      channelId: source.upstreamKey,
      kind,
      liveStatus: "none",
    })),
  )
  expect(result.items).toHaveLength(4)
  expect(result.removed).toEqual([])
  expect(state.classificationRequests.sort()).toEqual([
    `UULF${source.upstreamKey.slice(2)}`,
    `UUSH${source.upstreamKey.slice(2)}`,
  ])
})

test("missing classification playlists preserve known current and archived Shorts", async () => {
  const { backend, context } = fixture(
    ["current", "new"],
    [ordinary("current"), ordinary("new"), ordinary("archive")],
  )
  const retained = ["current", "archive"].map((id) => ({
    ...retainedItem(id, 1),
    metadata: { youtube: { videoId: id, channelId: source.upstreamKey, kind: "short" } },
  }))
  const result = await Effect.runPromise(
    backend.fetch(source, { ...emptyState, items: retained }, context),
  )
  expect(result.items?.map((item) => item.metadata.youtube)).toEqual(
    (
      [
        ["current", "short"],
        ["new", "unknown"],
        ["archive", "short"],
      ] as const
    ).map(([videoId, kind]) => ({
      videoId,
      channelId: source.upstreamKey,
      kind,
      liveStatus: "none",
    })),
  )
})

test("fresh playlist membership updates previously retained classification", async () => {
  const { backend, context, state } = fixture(["video"], [ordinary("video")])
  state.shortStatus = 200
  state.videoStatus = 200
  state.videoIds = ["video"]
  const previous = {
    ...retainedItem("video", 1),
    metadata: { youtube: { videoId: "video", channelId: source.upstreamKey, kind: "short" } },
  }
  const result = await Effect.runPromise(
    backend.fetch(source, { ...emptyState, items: [previous] }, context),
  )
  expect(result.items?.[0]?.metadata.youtube).toMatchObject({ kind: "video" })
})

test("classification failures retain typed errors rather than publishing guessed labels", async () => {
  const { backend, context, state } = fixture(["video"], [ordinary("video")])
  state.shortStatus = 429
  expect(
    await Effect.runPromise(backend.fetch(source, emptyState, context).pipe(Effect.flip)),
  ).toMatchObject({ _tag: "RateLimited", retryAfter: 12_000 })
  state.shortStatus = 503
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "YouTube returned 503",
  )
  state.shortStatus = 200
  state.shortIds = ["video"]
  state.wrongPlaylist = true
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "invalid classification data",
  )
  state.wrongPlaylist = false
  state.shortIds = Array.from({ length: 51 }, (_, index) => `short${index}`)
  await expect(Effect.runPromise(backend.fetch(source, emptyState, context))).rejects.toThrow(
    "invalid classification data",
  )
})
