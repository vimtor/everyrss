import { expect, test } from "bun:test"
import { Effect } from "effect"
import type { Item, JsonObject, Source } from "@feedbrew/core"
import { hideLiveStreams } from "../src/youtube.ts"
import type { HideLiveStreamsOptions } from "../src/youtube.ts"

const source: Source = {
  id: "source",
  provider: "youtube",
  upstreamKey: "UCHnyfMqiRRG1u-2MsSQLbXA",
  url: "https://www.youtube.com/channel/UCHnyfMqiRRG1u-2MsSQLbXA",
  name: "Example",
  createdAt: 0,
  updatedAt: 0,
}
const item = (metadata: JsonObject): Item => ({
  id: "item",
  sourceId: source.id,
  upstreamKey: "youtube:video",
  url: "https://www.youtube.com/watch?v=video",
  title: "Video",
  description: "",
  author: "Example",
  publishedAt: 0,
  updatedAt: 0,
  metadata,
})
const options: HideLiveStreamsOptions[] = [
  {},
  { replays: "keep" },
  { unknown: "drop" },
  { replays: "keep", unknown: "drop" },
]

test.each(options)(
  "livestream filter handles statuses and options %j without HTTP",
  async (settings) => {
    const step = hideLiveStreams(settings).transforms[0]!
    const cases = [
      { status: "none", keep: true },
      { status: "upcoming", keep: false },
      { status: "live", keep: false },
      { status: "ended", keep: settings.replays === "keep" },
      { status: "unknown", keep: settings.unknown !== "drop" },
    ]
    expect(step.matches(source)).toBe(true)
    expect(step.matches({ ...source, provider: "spotify" })).toBe(false)
    for (const entry of cases) {
      const original = item({
        youtube: {
          videoId: "video",
          channelId: source.upstreamKey,
          kind: "unknown",
          liveStatus: entry.status,
        },
      })
      const result = await Effect.runPromise(
        step.apply(original, source, {
          now: Effect.succeed(0),
          http: { get: () => Effect.die("Filtering must not retrieve content") },
        }),
      )
      expect(result).toEqual(entry.keep ? original : null)
    }
    for (const metadata of [
      {},
      { youtube: { videoId: "video", channelId: source.upstreamKey, kind: "video" } },
      { youtube: { liveStatus: "invalid" } },
    ]) {
      const original = item(metadata)
      const result = await Effect.runPromise(
        step.apply(original, source, {
          now: Effect.succeed(0),
          http: { get: () => Effect.die("Unexpected HTTP") },
        }),
      )
      expect(result).toEqual(settings.unknown === "drop" ? null : original)
    }
  },
)

test("livestream filter options have distinct cache revisions", () => {
  const revisions = options.map((settings) => hideLiveStreams(settings).transforms[0]!.revision)
  expect(new Set(revisions).size).toBe(options.length)
})
