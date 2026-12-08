import { expect, test } from "bun:test"
import { Effect } from "effect"
import {
  Engine,
  Feed,
  Format,
  NotFound,
  Plugin,
  Provider,
  RateLimited,
  Server,
  Store,
} from "../src/index.ts"
import type { Item, StoredSource } from "../src/index.ts"
import * as Effectful from "../src/effect/index.ts"
import { item } from "./fixtures.ts"

/** A provider written as plain async functions, the way someone without Effect would. */
function asyncProvider(feed: readonly Item[] = [item("a", 1)]) {
  const state = { upstream: [...feed], fetches: 0, limited: false }
  const plugin = Plugin.define({
    id: "test",
    providers: [
      {
        id: "test",
        matches: (url) => url.hostname === "test.example",
        ref: (url) => url.pathname.slice(1) || undefined,
        url: (ref) => new URL(`https://test.example/${ref}`),
        resolve: async (url) => {
          if (url.pathname === "/missing") throw new NotFound({ message: "No such channel" })
          return {
            key: url.pathname.slice(1),
            url: url.href,
            name: `Channel ${url.pathname.slice(1)}`,
            image: null,
          }
        },
        fetch: async () => {
          state.fetches++
          if (state.limited) throw new RateLimited({ message: "Slow down", retryAfter: 30_000 })
          return { items: state.upstream }
        },
      },
    ],
  })
  return { state, plugin }
}

function setup(options: Server.Options = {}, feed?: readonly Item[]) {
  const { state, plugin } = asyncProvider(feed)
  let now = 0
  const engine = Engine.create({
    store: Store.memory(),
    now: () => now,
    plugins: [
      plugin,
      Feed.define({ id: "mix", title: "Mix", sources: ["test/one", "test/two"] }),
      Format.rss(),
      Format.json(),
      Format.atom(),
    ],
  })
  const handler = Server.handler(engine, {
    basePath: "/rss",
    refreshAfter: 1000,
    ...options,
  })
  const get = (path: string, headers: Record<string, string> = {}) =>
    handler(new Request(`https://example.com${path}`, { headers }))
  return { state, engine, handler, get, tick: (ms: number) => (now += ms) }
}

test("The Promise engine runs async plugins and rejects with everyrss errors", async () => {
  const { engine } = setup()
  const source = await engine.open("test", "one")
  expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])
  expect(await engine.locate("https://test.example/two")).toBe("test/two")
  await expect(engine.openPath("https://test.example/missing")).rejects.toBeInstanceOf(NotFound)
})

test("The handler serves source and custom feeds, with ETags", async () => {
  const { get } = setup()
  const feed = await get("/rss/test/one")
  expect(feed.status).toBe(200)
  expect(feed.headers.get("content-type")).toContain("xml")
  expect(await feed.text()).toContain("<![CDATA[Channel one]]>")
  const again = await get("/rss/test/one", { "if-none-match": feed.headers.get("etag") ?? "" })
  expect(again.status).toBe(304)
  const mix = await get("/rss/feeds/mix/feed.json")
  expect(await mix.json()).toMatchObject({ title: "Mix" })
  const atom = await get("/rss/test/one/atom.xml")
  expect([atom.status, atom.headers.get("content-type")]).toEqual([
    200,
    "application/atom+xml; charset=utf-8",
  ])
  expect(await atom.text()).toContain('rel="self"')
})

test("The handler redirects links to their feeds and maps errors to statuses", async () => {
  const { get, state, tick } = setup()
  const redirect = await get(`/rss/?url=${encodeURIComponent("https://test.example/one")}`)
  expect([redirect.status, redirect.headers.get("location")]).toEqual([302, "/rss/test/one"])
  expect((await get("/rss/test/one/feed.unknown")).status).toBe(404)
  expect((await get("/rss/test/missing")).status).toBe(404)
  expect((await get("/rss/nope/one")).status).toBe(404)
  expect((await get("/elsewhere")).status).toBe(404)

  // A stale feed refreshes on read; a failed refresh serves the feed as it was.
  await get("/rss/test/three")
  tick(5000)
  state.limited = true
  const before = state.fetches
  const stale = await get("/rss/test/three")
  expect([stale.status, state.fetches - before]).toEqual([200, 1])
})

test("Promise plugins read URLs through the engine's fetch, and stores can be async functions", async () => {
  const seen: string[] = []
  const sources = new Map<string, StoredSource>()
  const aliases = new Map<string, string>()
  const store = Store.define({
    getAlias: async (alias) => aliases.get(alias),
    putAlias: async (alias, id) => void aliases.set(alias, id),
    getSource: async (id) => sources.get(id),
    putSource: async (source) => void sources.set(source.id, source),
    getResults: async () => new Map(),
    putResults: async () => {},
  })
  const plugin = Provider.define({
    id: "pages",
    matches: () => true,
    ref: () => "home",
    url: () => new URL("https://pages.example/home"),
    resolve: async (url, { get }) => ({
      key: "home",
      url: url.href,
      name: (await get(url.href)).text,
      image: null,
    }),
    fetch: async () => ({ items: [item("p", 1)] }),
  })
  const engine = Engine.create({
    store,
    plugins: [plugin, Format.rss()],
    fetch: async (url) => {
      seen.push(url)
      return new Response("Home page")
    },
  })
  const source = await engine.open("pages", "home")
  expect([source.name, seen, sources.has("pages:home")]).toEqual([
    "Home page",
    ["https://pages.example/home"],
    true,
  ])
})

test("Filters stay off until the handler enables them", async () => {
  const { get } = setup({}, [item("a", 1), item("b", 2)])
  const ignored = await get("/rss/test/one/feed.json?limit=1")
  expect((await ignored.json()).items).toHaveLength(2)
})

test("With filters on, readers adjust a feed with query parameters", async () => {
  const { get } = setup({ filters: true }, [
    item("a", 1, { title: "Cat videos" }),
    item("b", 2, { title: "Dog videos", description: "with a CAT cameo" }),
    item("c", 3, { title: "Bird videos" }),
  ])
  const keys = async (path: string) => {
    const response = await get(path)
    expect(response.status).toBe(200)
    return (await response.json()).items.map((entry: { id: string }) => entry.id)
  }
  expect(await keys("/rss/test/one/feed.json")).toEqual(["c", "b", "a"])
  expect(await keys("/rss/test/one/feed.json?include=cat")).toEqual(["b", "a"])
  expect(await keys("/rss/test/one/feed.json?exclude=Cat")).toEqual(["c"])
  expect(await keys("/rss/test/one/feed.json?include=videos&exclude=dog")).toEqual(["c", "a"])
  expect(await keys("/rss/test/one/feed.json?limit=2")).toEqual(["c", "b"])
  expect(await keys("/rss/test/one/feed.json?limit=100")).toEqual(["c", "b", "a"])
  expect(await keys("/rss/test/one/feed.json?limit=2&unknown=1")).toEqual(["c", "b"])
})

test("Filtered feeds have their own ETags and self links, and refuse a bad limit", async () => {
  const { get } = setup({ filters: true }, [item("a", 1), item("b", 2)])
  const unfiltered = await get("/rss/test/one/feed.json")
  const limited = await get("/rss/test/one/feed.json?limit=1")
  expect(limited.headers.get("etag")).not.toBe(unfiltered.headers.get("etag"))
  expect((await limited.clone().json()).feed_url).toBe(
    "https://example.com/rss/test/one/feed.json?limit=1",
  )
  expect((await limited.clone().json()).items).toHaveLength(1)
  const combined = await get("/rss/test/one/feed.json?limit=1&include=b")
  expect((await combined.json()).feed_url).toBe(
    "https://example.com/rss/test/one/feed.json?include=b&limit=1",
  )
  const again = await get("/rss/test/one/feed.json?limit=1", {
    "if-none-match": limited.headers.get("etag") ?? "",
  })
  expect(again.status).toBe(304)
  expect((await get("/rss/test/one/feed.json?limit=zero")).status).toBe(400)
  expect((await get("/rss/test/one/feed.json?limit=0")).status).toBe(400)
})

test("?limit is capped by the format's own limit", async () => {
  const { plugin } = asyncProvider([item("a", 1), item("b", 2), item("c", 3)])
  const engine = Engine.create({
    store: Store.memory(),
    plugins: [plugin, Format.json({ limit: 2 })],
  })
  const handler = Server.handler(engine, { filters: true })
  const response = await handler(new Request("https://example.com/test/one/feed.json?limit=10"))
  expect((await response.json()).items.map((entry: { id: string }) => entry.id)).toEqual(["c", "b"])
})

test("The Effect handler returns Effects of responses", async () => {
  const { plugin } = asyncProvider()
  const engine = Effectful.Engine.create({
    store: Effectful.Store.memory(),
    plugins: [plugin, Format.rss()],
  })
  const response = await Effect.runPromise(
    Effectful.Server.handler(engine)(new Request("https://example.com/test/one")),
  )
  expect(response.status).toBe(200)
})
