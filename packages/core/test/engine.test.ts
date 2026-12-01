import { expect, test } from "bun:test"
import { Effect } from "effect"
import {
  createEngine,
  definePlugin,
  filter,
  memoryStore,
  transform,
  Unavailable,
} from "../src/index.ts"
import type { Item, Provider } from "../src/index.ts"
import { rss } from "../src/formats.ts"
import { fakeHttp, item } from "./fixtures.ts"

/** A provider whose upstream window is whatever `upstream` holds, like YouTube's latest 15. */
function testProvider() {
  const state = { upstream: [] as Item[], resolves: 0, fetches: 0 }
  const provider: Provider = {
    id: "test",
    retain: 4,
    matches: (url) => url.hostname === "test.example",
    ref: (url) => (url.pathname.startsWith("/c/") ? url.pathname.slice(3) : undefined),
    url: (ref) => new URL(`https://test.example/c/${ref}`),
    resolve: (url) =>
      Effect.sync(() => {
        state.resolves++
        const key = url.pathname.startsWith("/c/") ? url.pathname.slice(3) : "fromvideo"
        return { key, url: url.href, name: `Channel ${key}`, image: null }
      }),
    fetch: () =>
      Effect.sync(() => {
        state.fetches++
        return { items: state.upstream }
      }),
  }
  return { state, plugin: definePlugin({ id: "test", providers: [provider] }) }
}

const engineWith = (...plugins: Parameters<typeof createEngine>[0]["plugins"]) => {
  const { state, plugin } = testProvider()
  const store = memoryStore()
  const engine = createEngine({
    store,
    http: fakeHttp(() => undefined).http,
    plugins: [plugin, ...plugins, rss()],
    limit: 3,
  })
  return { state, engine, store }
}

test("Opening a feed adds and fetches its source once, then reads it from the store", async () => {
  const { state, engine } = engineWith()
  state.upstream = [item("a", 1)]
  const first = await Effect.runPromise(engine.open("test", "one"))
  const again = await Effect.runPromise(engine.open("test", "one"))
  expect(first.feed).toEqual([item("a", 1)])
  expect(again.feed).toEqual(first.feed)
  expect([state.resolves, state.fetches]).toEqual([1, 1])
})

test("Refreshes keep items that left the upstream window, newest first, up to the provider's limit", async () => {
  const { state, engine } = engineWith()
  state.upstream = [item("a", 1), item("b", 2)]
  let source = await Effect.runPromise(engine.open("test", "one"))
  state.upstream = [item("c", 3), item("d", 4), item("e", 5)]
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.items.map((entry) => entry.key)).toEqual(["e", "d", "c", "b"])
  expect(source.feed?.map((entry) => entry.key)).toEqual(["e", "d", "c"])
})

test("Steps run in order, and a versioned step computes each item once", async () => {
  const calls: string[] = []
  const { state, engine } = engineWith(
    filter((entry) => entry.key !== "skip"),
    filter(
      (entry) => {
        calls.push(entry.key)
        return entry.title !== "spam"
      },
      { id: "expensive", version: "1" },
    ),
    transform((entry) => ({ ...entry, title: entry.title.toUpperCase() })),
  )
  state.upstream = [item("skip", 3), item("spam", 2, { title: "spam" }), item("keep", 1)]
  let source = await Effect.runPromise(engine.open("test", "one"))
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.map((entry) => entry.title)).toEqual(["KEEP"])
  expect(calls).toEqual(["spam", "keep"])
})

test("beforeCreate can refuse new sources while existing ones keep working", async () => {
  const { state, engine } = engineWith()
  state.upstream = [item("a", 1)]
  await Effect.runPromise(engine.open("test", "one"))
  const refuse = { beforeCreate: Effect.fail(new Unavailable({ message: "full" })) }
  expect(await Effect.runPromise(engine.open("test", "one", refuse))).toMatchObject({
    name: "Channel one",
  })
  expect(await Effect.runPromise(Effect.flip(engine.open("test", "two", refuse)))).toMatchObject({
    _tag: "Unavailable",
  })
  expect(state.resolves).toBe(1)
})

test("Links become feed paths, resolving only links that don't name a source", async () => {
  const { state, engine } = engineWith()
  expect(await Effect.runPromise(engine.locate("https://test.example/c/one"))).toBe("test/one")
  expect(state.resolves).toBe(0)
  expect(await Effect.runPromise(engine.locate("https://test.example/watch"))).toBe(
    "test/fromvideo",
  )
  expect(
    await Effect.runPromise(Effect.flip(engine.locate("https://elsewhere.example/"))),
  ).toMatchObject({
    _tag: "NotFound",
  })
})

test("Unknown providers and formats are not found", async () => {
  const { state, engine } = engineWith()
  state.upstream = [item("a", 1)]
  expect(await Effect.runPromise(Effect.flip(engine.open("nope", "one")))).toMatchObject({
    _tag: "NotFound",
  })
  const source = await Effect.runPromise(engine.open("test", "one"))
  expect(
    await Effect.runPromise(Effect.flip(engine.render(source, "feed.atom", ""))),
  ).toMatchObject({
    _tag: "NotFound",
  })
  expect((await Effect.runPromise(engine.render(source, undefined, ""))).contentType).toContain(
    "xml",
  )
})

test("Plugins can't register the same provider, step or format twice", () => {
  expect(() => createEngine({ store: memoryStore(), plugins: [rss(), rss()] })).toThrow(
    "Duplicate plugin: rss",
  )
  expect(() => createEngine({ store: memoryStore(), plugins: [] })).toThrow(
    "Install a format plugin",
  )
})
