import { expect, test } from "bun:test"
import { Effect } from "effect"
import { dedupe } from "../src/dedupe.ts"
import type { DuplicatesOptions } from "../src/dedupe.ts"
import * as effectEntry from "../src/effect/index.ts"
import { createEngine } from "../src/engine.ts"
import { InvalidInput } from "../src/errors.ts"
import { rss } from "../src/formats.ts"
import * as promiseEntry from "../src/index.ts"
import { defineFeed, definePlugin } from "../src/plugin-core.ts"
import type { PluginContext, Provider } from "../src/plugin-core.ts"
import type { Item } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import { fakeHttp, item } from "./fixtures.ts"

const day = 86_400_000

const context: PluginContext = {
  http: fakeHttp(() => undefined).http,
  now: Effect.succeed(0),
}

const deduped = async (items: readonly Item[], options: DuplicatesOptions = {}) => {
  const step = dedupe(options).feedSteps?.[0]
  if (!step) throw new Error("dedupe() has no feed step")
  return (await Effect.runPromise(step.apply(items, [], context))).map((entry) => entry.key)
}

/** A provider whose sources answer with the items they were given, keyed by their ref. */
function sourcePlugin(id: string, items: readonly Item[]) {
  const provider: Provider = {
    id,
    matches: (url) => url.hostname === `${id}.example`,
    ref: (url) => url.pathname.slice(1) || undefined,
    url: (ref) => new URL(`https://${id}.example/${ref}`),
    resolve: (url) =>
      Effect.succeed({ key: url.pathname.slice(1), url: url.href, name: id, image: null }),
    fetch: () => Effect.succeed({ items }),
  }
  return definePlugin({ id: `${id}-test`, providers: [provider] })
}

test("dedupe() drops the same link, whatever its title or date", async () => {
  const items = [
    item("a", 3 * day, { url: "https://www.youtube.com/watch?v=abc&si=share" }),
    item("b", 0, { title: "Something else", url: "https://youtube.com/watch?v=abc" }),
  ]
  expect(await deduped(items)).toEqual(["b"])
})

test("dedupe() matches titles without case, accents, punctuation or show suffixes", async () => {
  const items = [
    item("a", 0, { title: "¿Cómo aprendemos? | Podcast" }),
    item("b", 2 * day, { title: "como aprendemos" }),
    item("c", 2 * day, { title: "A different episode" }),
  ]
  expect(await deduped(items)).toEqual(["a", "c"])
})

test("dedupe() ignores bracketed format suffixes such as lyric videos", async () => {
  for (const format of ["Official Lyric Video", "Lyric Video", "Official 4K Video", "4K"]) {
    const items = [
      item("a", 0, { title: `A Song (${format})` }),
      item("b", day, { title: "A Song" }),
    ]
    expect(await deduped(items)).toEqual(["a"])
  }
})

test("dedupe() only matches titles published within its window", async () => {
  const items = [item("a", 0, { title: "Episode 1" }), item("b", 10 * day, { title: "Episode 1" })]
  expect(await deduped(items)).toEqual(["a", "b"])
  expect(await deduped(items, { window: 10 * day })).toEqual(["a"])
})

test("dedupe() drops the same enclosure", async () => {
  const audio = "https://cdn.example/episode.mp3"
  const items = [
    item("a", 0, {
      title: "A talk",
      url: "https://youtube.example/1",
      metadata: { enclosure: { url: audio, type: "audio/mpeg", length: 1234 } },
    }),
    item("b", day, {
      title: "A talk elsewhere",
      url: "https://spotify.example/1",
      metadata: { enclosure: { url: `${audio}?utm_source=feed`, length: "1234" } },
    }),
    // Not an enclosure: one needs a URL.
    item("c", 2 * day, {
      title: "Another talk",
      url: "https://other.example/1",
      metadata: { enclosure: audio },
    }),
  ]
  expect(await deduped(items)).toEqual(["a", "c"])
})

test("dedupe() keeps the earliest copy, or the provider you prefer", async () => {
  const items = [
    item("spotify:ep", 2 * day, { title: "Episode 1" }),
    item("youtube:abc", day, { title: "Episode 1" }),
    item("later", 0, { title: "Later" }),
  ]
  expect(await deduped(items)).toEqual(["youtube:abc", "later"])
  expect(await deduped(items, { prefer: ["spotify"] })).toEqual(["spotify:ep", "later"])
})

test("dedupe() joins the groups a copy is like, whatever the feed's order", async () => {
  const items = [
    item("youtube:a", 2 * day, { title: "Episode 1", url: "https://youtube.example/a" }),
    item("spotify:b", day, { title: "Episode 1", url: "https://spotify.example/b" }),
    item("apple:c", day, { title: "Episode One", url: "https://spotify.example/b" }),
  ]
  // `apple:c` is the same link as `spotify:b`, which is the same title as `youtube:a`.
  expect(await deduped(items)).toEqual(["spotify:b"])
})

test("dedupe() doesn't chain titles past the window", async () => {
  const items = [
    item("a", 4 * day, { title: "The Daily" }),
    item("b", 2 * day, { title: "The Daily" }),
    item("c", 0, { title: "The Daily" }),
  ]
  expect(await deduped(items)).toEqual(["b", "c"])
})

test("dedupe() keeps the feed's order, so a copy it keeps stays where it is", async () => {
  const items = [
    item("youtube:abc", 3 * day, { title: "Episode 1" }),
    item("newer", 2 * day, { title: "Something else" }),
    item("spotify:ep", day, { title: "Episode 1" }),
  ]
  expect(await deduped(items)).toEqual(["newer", "spotify:ep"])
  expect(await deduped(items, { prefer: ["youtube"] })).toEqual(["youtube:abc", "newer"])
})

test("dedupe() rejects a window that isn't a number of milliseconds", () => {
  for (const window of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => dedupe({ window })).toThrow(InvalidInput)
  }
})

test("dedupe() leaves an empty feed empty", async () => {
  expect(await deduped([])).toEqual([])
})

test("Filter.duplicates() is the same from both entry points", () => {
  expect(promiseEntry.Filter.duplicates).toBe(effectEntry.Filter.duplicates)
  expect(promiseEntry.Filter.duplicates().feedSteps?.[0]?.id).toBe("dedupe")
})

test("A custom feed's dedupe step runs on the merged items, not each source's own feed", async () => {
  const engine = createEngine({
    store: memoryStore(),
    plugins: [
      sourcePlugin("youtube", [
        item("youtube:abc", 5 * day, {
          title: "Episode 1 | Podcast",
          url: "https://youtube.example/watch/abc",
        }),
        // The same episode twice in one source: only the merged feed drops a copy.
        item("youtube:abc-copy", 5 * day, {
          title: "Episode 1 | Podcast",
          url: "https://youtube.example/watch/abc",
        }),
      ]),
      sourcePlugin("spotify", [
        item("spotify:ep", 4 * day, {
          title: "Episode 1",
          url: "https://spotify.example/episode/ep",
        }),
      ]),
      defineFeed({
        id: "mixed",
        title: "Mixed",
        sources: ["youtube/one", "spotify/two"],
        steps: [dedupe({ prefer: ["spotify"] })],
      }),
      rss(),
    ],
  })
  const feed = await Effect.runPromise(engine.feed("mixed"))
  expect(feed.items.map((entry) => entry.key)).toEqual(["spotify:ep"])
  const source = await Effect.runPromise(engine.open("youtube", "one"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["youtube:abc", "youtube:abc-copy"])
})
