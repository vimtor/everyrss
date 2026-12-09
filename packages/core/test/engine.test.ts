import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { NotFound, Unavailable } from "../src/errors.ts"
import { defineFeed, definePlugin } from "../src/plugin-core.ts"
import type { Fetched, Provider } from "../src/plugin-core.ts"
import type { Item } from "../src/schema.ts"
// Promise steps work in the Effect engine too: plugins are the same objects.
import { filter, transform, transformFeed } from "../src/promise-plugin.ts"
import { memoryStore } from "../src/store-core.ts"
import { rss } from "../src/formats.ts"
import { fakeHttp, item, reply } from "./fixtures.ts"

/** A provider whose upstream window is whatever `upstream` holds, like YouTube's latest 15. */
function testProvider() {
  const upstream: Item[] = []
  const state = { upstream, resolves: 0, fetches: 0 }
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
  // "two" was looked up, then refused before it was saved.
  expect(state.resolves).toBe(2)
})

test("beforeCreate only counts sources that are actually new", async () => {
  let checks = 0
  const counted = { beforeCreate: Effect.sync(() => void checks++) }
  const provider: Provider = {
    id: "test",
    matches: () => true,
    ref: (url) => url.pathname.slice(1) || undefined,
    url: (ref) => new URL(`https://test.example/${ref}`),
    resolve: (url) =>
      url.pathname === "/missing"
        ? Effect.fail(new NotFound({ message: "No such channel" }))
        : Effect.succeed({ key: "one", url: url.href, name: "One", image: null }),
    fetch: () => Effect.succeed({ items: [] }),
  }
  const engine = createEngine({
    store: memoryStore(),
    plugins: [definePlugin({ id: "test", providers: [provider] }), rss()],
  })
  await Effect.runPromise(engine.open("test", "one", counted))
  // Another name for the same channel, and a link that doesn't resolve: neither is a new source.
  await Effect.runPromise(engine.open("test", "alias", counted))
  await Effect.runPromise(Effect.flip(engine.open("test", "missing", counted)))
  expect(checks).toBe(1)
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

test("Refreshes drop items upstream confirmed gone, keep the feed on 304, and save validators", async () => {
  let next: Fetched = { items: [item("a", 1), item("b", 2)], validators: { page: "v1" } }
  const seen: Record<string, string>[] = []
  const provider: Provider = {
    id: "test",
    matches: () => true,
    ref: () => "one",
    url: () => new URL("https://test.example/c/one"),
    resolve: () =>
      Effect.succeed({ key: "one", url: "https://test.example", name: "One", image: null }),
    fetch: (source) =>
      Effect.sync(() => {
        seen.push({ ...source.validators })
        return next
      }),
  }
  const engine = createEngine({
    store: memoryStore(),
    plugins: [definePlugin({ id: "test", providers: [provider] }), rss()],
  })
  let source = await Effect.runPromise(engine.open("test", "one"))
  next = { items: [], notModified: true }
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["b", "a"])
  expect(source.validators).toEqual({ page: "v1" })
  next = { items: [item("c", 3)], removed: ["a"], validators: { page: "v2" } }
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["c", "b"])
  expect(seen).toEqual([{}, { page: "v1" }, { page: "v1" }])
})

test("A saved step result is recomputed once it's older than freshFor", async () => {
  let now = 0
  let calls = 0
  const { state, plugin } = testProvider()
  const engine = createEngine({
    store: memoryStore(),
    now: () => now,
    plugins: [
      plugin,
      transform(
        (entry) => {
          calls++
          return entry
        },
        { id: "fresh", version: "1", freshFor: 1000 },
      ),
      rss(),
    ],
  })
  state.upstream = [item("a", 1)]
  let source = await Effect.runPromise(engine.open("test", "one"))
  now = 500
  source = await Effect.runPromise(engine.refresh(source))
  expect(calls).toBe(1)
  now = 2000
  await Effect.runPromise(engine.refresh(source))
  expect(calls).toBe(2)
})

test("A versioned step's results it doesn't save still apply, and run again next refresh", async () => {
  const calls: string[] = []
  const { state, plugin } = testProvider()
  const engine = createEngine({
    store: memoryStore(),
    plugins: [
      plugin,
      definePlugin({
        id: "pending",
        steps: [
          {
            id: "pending",
            version: "1",
            save: (result) => result?.kind !== "pending",
            apply: (entry) =>
              Effect.sync(() => {
                calls.push(entry.key)
                return { ...entry, kind: entry.key === "a" ? "pending" : "done" }
              }),
          },
        ],
      }),
      rss(),
    ],
  })
  state.upstream = [item("a", 2), item("b", 1)]
  let source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.map((entry) => entry.kind)).toEqual(["pending", "done"])
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.map((entry) => entry.kind)).toEqual(["pending", "done"])
  expect(calls).toEqual(["a", "b", "a"])
})

test("A versioned step's save() gets the item it ran on, so it can hold an item back unsaved", async () => {
  const calls: string[] = []
  const { state, plugin } = testProvider()
  const engine = createEngine({
    store: memoryStore(),
    plugins: [
      plugin,
      definePlugin({
        id: "held",
        steps: [
          {
            id: "held",
            version: "1",
            // Both are dropped, but only the answer for "b" is final.
            save: (result, entry) => result !== null || entry.key === "b",
            apply: (entry) =>
              Effect.sync(() => {
                calls.push(entry.key)
                return entry.key === "c" ? entry : null
              }),
          },
        ],
      }),
      rss(),
    ],
  })
  state.upstream = [item("a", 3), item("b", 2), item("c", 1)]
  let source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["c"])
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["c"])
  expect(calls).toEqual(["a", "b", "c", "a"])
})

test("Feed steps see the whole feed, after the item steps", async () => {
  const { state, engine } = engineWith(
    transformFeed((items) => items.filter((entry, index) => index % 2 === 0)),
  )
  state.upstream = [item("a", 1), item("b", 2), item("c", 3)]
  const source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["c", "a"])
})

test("Feed steps get the plugin context, for the engine's HTTP client and clock", async () => {
  const { state, plugin } = testProvider()
  const engine = createEngine({
    store: memoryStore(),
    http: fakeHttp([["https://test.example/hidden", reply("b")]]).http,
    now: () => 2,
    plugins: [
      plugin,
      transformFeed(async (items, _sources, { get, now }) => {
        const hidden = (await get("https://test.example/hidden")).text
        return items.filter((entry) => entry.key !== hidden && entry.publishedAt <= now())
      }),
      rss(),
    ],
  })
  state.upstream = [item("a", 1), item("b", 2), item("c", 3)]
  const source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])
})

test("A callback that throws names the function that made its step, or the step's id", async () => {
  const broken = () => {
    throw new Error("boom")
  }
  for (const [plugin, message] of [
    [filter(broken), "Filter.items() failed"],
    [transform(broken), "Transform.items() failed"],
    [transformFeed(broken), "Transform.feed() failed"],
    [filter(broken, { id: "mine" }), "Step mine failed"],
  ] as const) {
    const { state, engine } = engineWith(plugin)
    state.upstream = [item("a", 1)]
    expect(await Effect.runPromise(Effect.flip(engine.open("test", "one")))).toMatchObject({
      _tag: "UpstreamError",
      message,
    })
  }
})

test("A custom feed merges its sources newest first, with steps of its own", async () => {
  const { state, plugin } = testProvider()
  const engine = createEngine({
    store: memoryStore(),
    plugins: [
      plugin,
      defineFeed({
        id: "mix",
        title: "My mix",
        sources: ["test/one", "https://test.example/c/two"],
        steps: [filter((entry) => entry.key !== "skip")],
        limit: 2,
      }),
      rss(),
    ],
  })
  state.upstream = [item("a", 1), item("skip", 9), item("b", 4)]
  const feed = await Effect.runPromise(engine.feed("mix"))
  expect(feed.sources.map((source) => source.id)).toEqual(["test:one", "test:two"])
  expect(feed.items.map((entry) => entry.key)).toEqual(["b", "a"])
  const rendered = await Effect.runPromise(
    engine.render(feed, undefined, "https://example.com/mix.xml"),
  )
  expect(rendered.body).toContain("<![CDATA[My mix]]>")
  expect(await Effect.runPromise(Effect.flip(engine.feed("nope")))).toMatchObject({
    _tag: "NotFound",
  })
})

test("Custom feeds' versioned steps save their own results, even under one id", async () => {
  const { state, plugin } = testProvider()
  const store = memoryStore()
  const titled = (title: string) => transform((entry) => ({ ...entry, title }), { version: "1" })
  const engine = createEngine({
    store,
    plugins: [
      plugin,
      titled("source"),
      defineFeed({ id: "en", title: "EN", sources: ["test/one"], steps: [titled("Hello")] }),
      defineFeed({ id: "es", title: "ES", sources: ["test/one"], steps: [titled("Hola")] }),
      rss(),
    ],
  })
  state.upstream = [item("a", 1)]
  await Effect.runPromise(engine.feed("en"))
  const es = await Effect.runPromise(engine.feed("es"))
  expect(es.items.map((entry) => entry.title)).toEqual(["Hola"])
  // A source's own step keeps the key it always had, so results saved before still count.
  const saved = await Effect.runPromise(
    store.getResults(["transform/transform@1/a", "transform/transform@1/feed:en/test:one/a"]),
  )
  expect([...saved.keys()]).toEqual([
    "transform/transform@1/a",
    "transform/transform@1/feed:en/test:one/a",
  ])
})

test("A step with state gets what it kept for each source, and in each custom feed, last time", async () => {
  const { state, plugin } = testProvider()
  const seen: (string | undefined)[] = []
  const counter = definePlugin({
    id: "counter",
    steps: [
      {
        id: "count",
        apply: (entry) => Effect.succeed(entry),
        applyWithState: (items, source, _context, kept) =>
          Effect.sync(() => {
            seen.push(kept)
            return {
              items: items.slice(1),
              state: `${source.id} ${Number(kept?.split(" ")[1] ?? 0) + 1}`,
            }
          }),
      },
    ],
  })
  const store = memoryStore()
  const engine = createEngine({
    store,
    plugins: [
      plugin,
      counter,
      defineFeed({ id: "mix", title: "Mix", sources: ["test/one"], steps: [counter] }),
      rss(),
    ],
  })
  state.upstream = [item("a", 3), item("b", 2), item("c", 1)]
  const source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.map((entry) => entry.key)).toEqual(["b", "c"])
  await Effect.runPromise(engine.refresh(source))
  await Effect.runPromise(engine.open("test", "two"))
  const feed = await Effect.runPromise(engine.feed("mix"))
  expect(feed.items.map((entry) => entry.key)).toEqual(["c"])
  expect(seen).toEqual([undefined, "test:one 1", undefined, undefined])
})

test("A source's first fetch starts its steps' state over, whatever was saved for its id", async () => {
  const { state, plugin } = testProvider()
  const kept: (string | undefined)[] = []
  const remember = definePlugin({
    id: "remember",
    steps: [
      {
        id: "seen",
        apply: (entry) => Effect.succeed(entry),
        applyWithState: (items, _source, _context, saved) =>
          Effect.sync(() => {
            kept.push(saved)
            return { items, state: "after" }
          }),
      },
    ],
  })
  const store = memoryStore()
  // State an earlier source by the same id left, such as one removed and then added again.
  await Effect.runPromise(store.putResults(new Map([["remember/seen@#test:one", "before"]])))
  const engine = createEngine({ store, plugins: [plugin, remember, rss()] })
  state.upstream = [item("a", 1)]
  const source = await Effect.runPromise(engine.open("test", "one"))
  await Effect.runPromise(engine.refresh(source))
  expect(kept).toEqual([undefined, "after"])
})
