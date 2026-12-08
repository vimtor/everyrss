import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { Engine, Format, Plugin } from "../src/index.ts"
import { definePlugin } from "../src/plugin-core.ts"
import type { Item } from "../src/schema.ts"
import { fakeHttp, memoryStore, reply, testEngine } from "../src/testing.ts"
import type { TestRequest } from "../src/testing.ts"
import { item } from "./fixtures.ts"

/** An Effect provider that takes its name from the page it resolves through the injected HTTP. */
const effectPlugin = (items: readonly Item[]) =>
  definePlugin({
    id: "pages",
    providers: [
      {
        id: "pages",
        matches: (url) => url.hostname === "pages.example",
        ref: (url) => url.pathname.slice(1) || undefined,
        url: (ref) => new URL(`https://pages.example/${ref}`),
        resolve: (url, { http }) =>
          http.get(url.href).pipe(
            Effect.map((page) => ({
              key: url.pathname.slice(1),
              url: url.href,
              name: page.text,
              image: null,
            })),
          ),
        fetch: () => Effect.succeed({ items }),
      },
    ],
  })

/** The same provider as plain async functions, for the Promise engine. */
const asyncPlugin = () =>
  Plugin.define({
    id: "pages",
    providers: [
      {
        id: "pages",
        matches: (url) => url.hostname === "pages.example",
        ref: (url) => url.pathname.slice(1) || undefined,
        url: (ref) => new URL(`https://pages.example/${ref}`),
        resolve: async (url, { get }) => ({
          key: url.pathname.slice(1),
          url: url.href,
          name: (await get(url.href)).text,
          image: null,
        }),
        fetch: async () => ({ items: [item("a", 1)] }),
      },
    ],
  })

test("testEngine() runs a provider against routes and renders its feed", async () => {
  const engine = testEngine({
    plugins: [effectPlugin([item("a", 1)]), Format.rss()],
    routes: [
      ["https://pages.example/@one", reply("One")],
      [/pages\.example\/@two/, reply("Two")],
    ],
  })
  const source = await engine.open("pages", "@one")
  expect(source.name).toBe("One")
  expect(engine.requests).toEqual(["GET https://pages.example/@one"])
  const rendered = await engine.render(source, "rss.xml", "https://feeds.example/pages/@one")
  expect(rendered.body).toContain("<![CDATA[One]]>")
  expect(rendered.body).toContain("https://example.com/a")
})

test("Routes answer in order and a function route can pass to the next one", async () => {
  const engine = testEngine({
    plugins: [effectPlugin([]), Format.rss()],
    routes: [
      (url) => (url.pathname === "/@first" ? undefined : reply(`Page ${url.pathname}`)),
      ["https://pages.example", reply("Fallback")],
    ],
  })
  expect((await engine.open("pages", "@first")).name).toBe("Fallback")
  expect((await engine.open("pages", "@second")).name).toBe("Page /@second")
  expect(engine.requests).toEqual([
    "GET https://pages.example/@first",
    "GET https://pages.example/@second",
  ])
})

test("fakeHttp().fetch works as the Promise engine's fetch", async () => {
  const fake = fakeHttp([["https://pages.example", reply("Page")]])
  const engine = Engine.create({
    store: memoryStore(),
    fetch: fake.fetch,
    plugins: [asyncPlugin(), Format.rss()],
  })
  const source = await engine.open("pages", "@one")
  expect(source.name).toBe("Page")
  expect(fake.requests).toEqual(["GET https://pages.example/@one"])
})

test("fakeHttp().http works as the Effect engine's HTTP", async () => {
  const { http, requests } = fakeHttp([[/pages\.example/, reply("Effect")]])
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [effectPlugin([]), Format.rss()],
  })
  expect((await Effect.runPromise(engine.open("pages", "@one"))).name).toBe("Effect")
  expect(requests).toEqual(["GET https://pages.example/@one"])
})

test("Replies look like the real client's: lowercase headers and the request URL", async () => {
  const seen: Record<string, string>[] = []
  const { http } = fakeHttp([
    [
      "https://pages.example",
      (url, request) => {
        seen.push(request.headers)
        return reply("Page", 200, { ETag: '"v1"', "Retry-After": "120" })
      },
    ],
  ])
  const response = await Effect.runPromise(
    http.get("https://pages.example/@one", { "If-None-Match": '"v1"' }),
  )
  expect(response).toEqual({
    status: 200,
    url: "https://pages.example/@one",
    headers: { etag: '"v1"', "retry-after": "120" },
    text: "Page",
  })
  expect(seen).toEqual([{ "if-none-match": '"v1"' }])
})

test("Bodiless statuses carry no body, on either HTTP", async () => {
  const fake = fakeHttp([
    ["https://pages.example/http", reply("ignored", 304)],
    ["https://pages.example/fetch", reply("ignored", 205)],
  ])
  const viaHttp = await Effect.runPromise(fake.http.get("https://pages.example/http"))
  expect(viaHttp.status).toBe(304)
  expect(viaHttp.text).toBe("")
  const viaFetch = await fake.fetch("https://pages.example/fetch")
  expect(viaFetch.status).toBe(205)
  expect(await viaFetch.text()).toBe("")
})

test("The Promise fetch passes the method, body and headers to routes", async () => {
  const seen: TestRequest[] = []
  const fake = fakeHttp([
    [
      "https://pages.example/action",
      (_url, request) => {
        seen.push(request)
        return reply("héllo ✓ 日本語", 201, { "X-Test": "yes" })
      },
    ],
  ])
  const response = await fake.fetch("https://pages.example/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"text":"日本語"}',
  })
  expect(seen).toEqual([
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"text":"日本語"}',
    },
  ])
  expect(response.status).toBe(201)
  expect(response.headers.get("x-test")).toBe("yes")
  expect(await response.text()).toBe("héllo ✓ 日本語")
  expect(fake.requests).toEqual(["POST https://pages.example/action"])
})

test("Unanswered requests are 404s, and requests are recorded with their method", async () => {
  const fake = fakeHttp([])
  const response = await fake.fetch("https://pages.example/nope", { method: "GET" })
  expect(response.status).toBe(404)
  expect(await response.text()).toBe("")
  expect(fake.requests).toEqual(["GET https://pages.example/nope"])
})
