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
function asyncProvider() {
  const upstream: Item[] = [item("a", 1)]
  const state = { upstream, fetches: 0, limited: false }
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

function setup() {
  const { state, plugin } = asyncProvider()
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
  const handler = Server.handler(engine, { basePath: "/rss", refreshAfter: 1000 })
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
