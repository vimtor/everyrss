import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { InvalidInput } from "../src/errors.ts"
import { rss } from "../src/formats.ts"
import { Filter } from "../src/index.ts"
import * as Effectful from "../src/effect/index.ts"
import { definePlugin } from "../src/plugin-core.ts"
import type { Provider } from "../src/plugin-core.ts"
import type { Item } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import { fakeHttp, item } from "./fixtures.ts"

const provider: Provider = {
  id: "test",
  matches: (url) => url.hostname === "test.example",
  ref: () => "one",
  url: () => new URL("https://test.example/c/one"),
  resolve: () =>
    Effect.succeed({ key: "one", url: "https://test.example/c/one", name: "One", image: null }),
  fetch: () => Effect.succeed({ items: [] }),
}

/** The keys a feed keeps after its steps ran, newest first. */
const keys = async (
  items: readonly Item[],
  ...steps: Parameters<typeof createEngine>[0]["plugins"]
) => {
  const source = { ...provider, fetch: () => Effect.succeed({ items }) }
  const engine = createEngine({
    store: memoryStore(),
    http: fakeHttp(() => undefined).http,
    plugins: [definePlugin({ id: "test", providers: [source] }), ...steps, rss()],
  })
  const opened = await Effect.runPromise(engine.open("test", "one"))
  return opened.feed?.map((entry) => entry.key)
}

const items = [
  item("short", 5, { duration: 30_000 }),
  item("min", 4, { duration: 60_000 }),
  item("edge", 3, { duration: 3_600_000 }),
  item("long", 2, { duration: 3_723_000 }),
  item("unknown", 1, { duration: null }),
]

test("Filter.duration() drops items outside the range and keeps items with no duration", async () => {
  expect(await keys(items, Filter.duration({ min: "1m", max: "1h" }))).toEqual([
    "min",
    "edge",
    "unknown",
  ])
  expect(await keys(items, Filter.duration({ min: 60 }))).toEqual([
    "min",
    "edge",
    "long",
    "unknown",
  ])
  expect(await keys(items, Filter.duration({ max: 60 }))).toEqual(["short", "min", "unknown"])
})

test("Filter.duration() takes seconds or strings like 90s, 10m and 1h30m, inclusively", async () => {
  expect(await keys(items, Filter.duration({ min: "1h2m3s" }))).toEqual(["long", "unknown"])
  expect(await keys(items, Filter.duration({ min: "90s", max: "2h" }))).toEqual([
    "edge",
    "long",
    "unknown",
  ])
  expect(await keys(items, Filter.duration({ min: "90", max: "7200" }))).toEqual([
    "edge",
    "long",
    "unknown",
  ])
  expect(await keys(items, Filter.duration({ min: 90, max: 7200 }))).toEqual([
    "edge",
    "long",
    "unknown",
  ])
})

test("Filter.duration() keeps items whose provider reports no number as a duration", async () => {
  // A plugin written in plain JavaScript may leave the field out instead of setting it to null.
  const missing = { ...item("missing", 2) }
  Reflect.deleteProperty(missing, "duration")
  expect(
    await keys(
      [item("nan", 3, { duration: Number.NaN }), missing as Item, items[0] as Item],
      Filter.duration({ min: "1m" }),
    ),
  ).toEqual(["nan", "missing"])
})

test("Filter.duration() refuses options that can't mean anything", () => {
  expect(() => Filter.duration()).toThrow(InvalidInput)
  expect(() => Filter.duration({})).toThrow(InvalidInput)
  expect(() => Filter.duration({ min: "10 minutes" })).toThrow(InvalidInput)
  expect(() => Filter.duration({ min: -1 })).toThrow(InvalidInput)
  expect(() => Filter.duration({ max: `${"9".repeat(20)}h` })).toThrow(InvalidInput)
  expect(() => Filter.duration({ min: "2h", max: "1h" })).toThrow(InvalidInput)
})

test("Filter.duration() is the same in both entry points", () => {
  expect(Effectful.Filter.duration).toBe(Filter.duration)
})
