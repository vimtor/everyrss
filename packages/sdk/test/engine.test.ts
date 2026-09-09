import { afterEach, describe, expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import {
  anonymous,
  Crypto,
  definePlugin,
  filter,
  FeedDocument,
  FeedPage,
  Http,
  transform,
  UpstreamError,
  UrlInfo,
  UrlPage,
} from "@feedbrew/core"
import type { AuthAdapter, FetchedItem, Plugin, Principal, Source } from "@feedbrew/core"
import { httpBasic } from "@feedbrew/auth/http-basic"
import { apiKey } from "@feedbrew/auth/api-key"
import { create } from "@feedbrew/plugin/create"
import { rss } from "@feedbrew/plugin/rss"
import { matter } from "@feedbrew/plugin/matter"
import { json } from "@feedbrew/plugin/json"
import { sources } from "@feedbrew/plugin/sources"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"
import type { FeedBrew } from "../src/index.ts"

const principal: Principal = { subject: "admin", role: "admin" }
const instances: FeedBrew[] = []
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()))
})

function fixture(
  extra: readonly Plugin[] = [],
  auth: AuthAdapter = httpBasic({ username: "admin", password: "secret" }),
  crypto: Layer.Layer<Crypto> = Crypto.layer,
) {
  const state = {
    time: 1_000_000,
    requests: 0,
    resolutions: 0,
    transforms: 0,
    failure: false,
    title: "Original",
  }
  const realClock = Context.get(Context.empty(), Clock.Clock)
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => state.time,
    currentTimeMillis: Effect.sync(() => state.time),
    currentTimeNanosUnsafe: () => realClock.currentTimeNanosUnsafe(),
    currentTimeNanos: realClock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => realClock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: realClock.monotonicTimeNanos,
    sleep: (duration) => realClock.sleep(duration),
  }
  const provider = definePlugin({
    id: "fixture",
    version: "1",
    sources: [
      {
        id: "fixture",
        revision: "1",
        backends: [
          {
            id: "fixture-http",
            revision: "1",
            matches: (url) => url.hostname === "example.com",
            resolve: (url) =>
              Effect.sync(() => {
                state.resolutions++
                return {
                  upstreamKey: url.pathname,
                  url: url.toString(),
                  name: url.pathname.slice(1),
                }
              }),
            fetch: (source) =>
              Effect.gen(function* () {
                state.requests++
                if (state.failure) return yield* new UpstreamError({ message: "Offline" })
                return {
                  items: [
                    item(source, state.title, 30),
                    item(source, "hidden", 20),
                    item(source, "Older", 10),
                  ],
                  freshFor: 60_000,
                  etag: undefined,
                  lastModified: undefined,
                }
              }),
          },
        ],
      },
    ],
  })
  const feed = createFeedBrew({
    storage: memory(),
    auth,
    crypto,
    clock,
    http: Layer.succeed(Http, {
      get: () => Effect.fail(new UpstreamError({ message: "Unexpected network access" })),
    }),
    plugins: [
      provider,
      filter(
        (item) => {
          state.transforms++
          return item.title !== "hidden"
        },
        { id: "hide", revision: "1" },
      ),
      rss(),
      create({ id: "reading", filter: (source) => source.url.endsWith("/one") }),
      ...extra,
    ],
  })
  instances.push(feed)
  return { feed, state }
}

function item(source: Source, title: string, time: number): FetchedItem {
  return {
    upstreamKey: `fixture:${source.upstreamKey}:${time}`,
    sourceId: source.id,
    title,
    url: `https://example.com${source.upstreamKey}/${time}`,
    description: "Text",
    author: source.name,
    publishedAt: time,
    updatedAt: time,
    metadata: {},
  }
}

const render = (feed: FeedBrew, id: string, limit = 100) =>
  feed.api.render(principal, {
    id,
    format: "rss.xml",
    selfUrl: `https://feedbrew.test/f/${id}/rss.xml`,
    limit,
  })

describe("URL and feed engine", () => {
  test("Matter refreshes build dates on cached content while RSS and JSON stay stable", async () => {
    const { feed, state } = fixture([matter(), json()])
    state.time = 1_000_900
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    expect(url.feeds.find((entry) => entry.id === url.id)?.formats).toContainEqual({
      format: "matter.xml",
      path: `/f/${url.id}/matter.xml`,
    })
    expect(JSON.stringify(feed.openapi)).toContain("matter.xml")
    const path = `https://feedbrew.test/f/${url.id}/matter.xml`
    const standard = await render(feed, url.id)
    const jsonPath = `https://feedbrew.test/f/${url.id}/feed.json`
    const jsonResponse = await feed.handler(new Request(jsonPath))
    const first = await feed.handler(new Request(path))
    const body = await first.text()
    expect(first.status).toBe(200)
    expect(first.headers.get("content-type")).toBe("application/xml; charset=utf-8")
    expect(first.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate")
    expect(body).toBe(
      standard.body
        .replace(`/f/${url.id}/rss.xml`, `/f/${url.id}/matter.xml`)
        .replace(
          /<lastBuildDate>.*?<\/lastBuildDate>/,
          "<lastBuildDate>Thu, 01 Jan 1970 00:16:40 GMT</lastBuildDate>",
        ),
    )
    expect(body.match(/<item>/g)).toHaveLength(2)
    expect(body).not.toContain("hidden")
    const headers = { "if-none-match": `W/${first.headers.get("etag")!}` }
    state.time += 50
    expect((await feed.handler(new Request(path, { headers }))).status).toBe(304)
    // Cross a second without expiring the one-second materialized-document cache.
    state.time += 100
    const second = await feed.handler(new Request(path, { headers }))
    expect(second.status).toBe(200)
    expect(second.headers.get("etag")).not.toBe(first.headers.get("etag"))
    expect(await second.text()).toBe(body.replace("00:16:40 GMT", "00:16:41 GMT"))
    expect(await render(feed, url.id)).toEqual(standard)
    expect(
      (
        await feed.handler(
          new Request(path.replace("matter.xml", "rss.xml"), {
            headers: { "if-none-match": standard.etag },
          }),
        )
      ).status,
    ).toBe(304)
    expect(
      (
        await feed.handler(
          new Request(jsonPath, {
            headers: { "if-none-match": jsonResponse.headers.get("etag")! },
          }),
        )
      ).status,
    ).toBe(304)
    const document = Schema.decodeUnknownSync(FeedDocument)(await jsonResponse.json())
    expect(document.items.map((item) => item.updatedAt)).toEqual([30, 10])
    state.time += 2_000
    expect((await feed.handler(new Request(path, { headers }))).status).toBe(200)
    expect(state.requests).toBe(1)
    expect(state.transforms).toBe(3)
  })

  test("Matter supports empty feeds and applies caps after filtering", async () => {
    expect(() => matter({ limit: 0 })).toThrow()
    expect(() => matter({ limit: 101 })).toThrow()
    const { feed } = fixture([matter({ limit: 1 })])
    const path = "https://feedbrew.test/f/reading/matter.xml?limit=100"
    const empty = await feed.handler(new Request(path))
    expect(empty.status).toBe(200)
    const body = await empty.text()
    expect(body).toContain("<lastBuildDate>Thu, 01 Jan 1970 00:16:40 GMT</lastBuildDate>")
    expect(body).not.toContain("<item>")
    await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const populated = await feed.handler(new Request(path))
    expect(populated.status).toBe(200)
    const capped = await populated.text()
    expect(capped.match(/<item>/g)).toHaveLength(1)
    expect(capped).toContain("<title><![CDATA[Original]]></title>")
    expect(capped).not.toContain("hidden")
    expect(capped).not.toContain("Older")
  })

  test("feed catalog includes empty configured feeds and paginates without duplicating aggregates", async () => {
    const { feed, state } = fixture([json()], apiKey({ key: "secret" }))
    expect((await feed.api.listFeeds(principal)).map((entry) => entry.id)).toEqual(["reading"])
    const one = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const two = await feed.api.createUrl(principal, { url: "https://example.com/two" })
    const ids: string[] = []
    let after: string | null = null
    do {
      const response = await feed.handler(
        new Request(`https://feedbrew.test/api/feeds?limit=1${after ? `&after=${after}` : ""}`, {
          headers: { authorization: "Bearer secret" },
        }),
      )
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      const page = Schema.decodeUnknownSync(FeedPage)(await response.json())
      ids.push(...page.items.map((entry) => entry.id))
      after = page.next
    } while (after !== null)
    expect(ids).toEqual([one.id, two.id, "reading"].sort())
    expect((await feed.api.listFeeds(principal, [one.id])).map((entry) => entry.id)).toEqual(
      [one.id, "reading"].sort(),
    )
    expect(state.requests).toBe(0)
    expect((await feed.handler(new Request("https://feedbrew.test/api/feeds"))).status).toBe(401)
  })

  test("URL deletion resolves aliases without registering missing sources", async () => {
    const { feed, state } = fixture([], apiKey({ key: "secret" }))
    const one = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const remove = (reference: string, authorization = "Bearer secret") =>
      feed.handler(
        new Request(`https://feedbrew.test/api/urls/${encodeURIComponent(reference)}`, {
          method: "DELETE",
          headers: { authorization },
        }),
      )
    expect((await remove("https://example.com/one?alias=another", "Bearer invalid")).status).toBe(
      401,
    )
    expect(state.resolutions).toBe(1)
    expect((await remove("https://example.com/missing")).status).toBe(404)
    expect((await feed.api.listUrls(principal)).map((entry) => entry.id)).toEqual([one.id])
    expect((await remove("https://example.com/one?alias=another")).status).toBe(204)
    expect(await feed.api.listUrls(principal)).toEqual([])
    const two = await feed.api.createUrl(principal, { url: "https://example.com/two" })
    const resolved = state.resolutions
    expect((await remove(two.url)).status).toBe(204)
    expect(state.resolutions).toBe(resolved)
    expect((await remove(two.id)).status).toBe(404)
  })

  test("JSON feeds expose transformed items, limits, cache validators, and private access", async () => {
    const { feed } = fixture(
      [json(), sources({ visibility: "private" })],
      apiKey({ key: "secret" }),
    )
    const one = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const path = `https://feedbrew.test/f/${one.id}/feed.json?limit=1`
    expect(one.feeds.find((entry) => entry.id === one.id)?.formats).toContainEqual({
      format: "feed.json",
      path: `/f/${one.id}/feed.json`,
    })
    const response = await feed.handler(
      new Request(path, { headers: { authorization: "Bearer secret" } }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("application/json")
    const document = Schema.decodeUnknownSync(FeedDocument)(await response.json())
    expect(document.id).toBe(one.id)
    expect(document.title).toBe("one")
    expect(document.items.map((entry) => entry.title)).toEqual(["Original"])
    expect(document.items[0]?.id).toMatch(/^[A-Za-z0-9]{21}$/)
    const etag = response.headers.get("etag")!
    expect(
      (
        await feed.handler(
          new Request(path, {
            headers: {
              authorization: "Bearer secret",
              "if-none-match": etag,
            },
          }),
        )
      ).status,
    ).toBe(304)
    expect(
      (await feed.handler(new Request(path, { headers: { "if-none-match": etag } }))).status,
    ).toBe(401)
    const formats = feed.openapi.paths?.["/f/{id}/{format}"]?.get?.responses?.["200"]
    expect(formats).toHaveProperty("content.application/json.schema.properties.items")
  })

  test("alphanumeric source and item IDs survive registration and content refreshes", async () => {
    const seen = new Map<string, string>()
    const capture = transform((item) => {
      seen.set(item.upstreamKey, item.id)
      return item
    })
    const { feed, state } = fixture([capture])
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    expect(url.id).toMatch(/^[A-Za-z0-9]{21}$/)
    expect((await feed.api.createUrl(principal, { url: url.url })).id).toBe(url.id)
    await render(feed, url.id)
    const original = new Map(seen)
    expect(original.size).toBe(2)
    for (const id of original.values()) expect(id).toMatch(/^[A-Za-z0-9]{21}$/)
    expect(new Set([url.id, ...original.values()]).size).toBe(3)
    state.time += 61_000
    state.title = "Updated"
    expect((await render(feed, url.id)).body).toContain("Updated")
    expect(seen).toEqual(original)
    expect(state.requests).toBe(2)
  })

  test("mixed-case IDs paginate in the same order as the storage cursor", async () => {
    const ids = ["a".repeat(21), "Z".repeat(21), "B".repeat(21)]
    let next = 0
    const crypto = Layer.effect(
      Crypto,
      Effect.gen(function* () {
        const live = yield* Crypto
        return { ...live, id: Effect.sync(() => ids[next++]!) }
      }),
    ).pipe(Layer.provide(Crypto.layer))
    const { feed } = fixture([], undefined, crypto)
    for (const name of ["one", "two", "three"])
      await feed.api.createUrl(principal, { url: `https://example.com/${name}` })
    const received: string[] = []
    let after: string | null = null
    for (let page = 0; page < ids.length; page++) {
      const query = after === null ? "" : `&after=${after}`
      const response = await feed.handler(
        new Request(`https://feedbrew.test/api/urls?limit=1${query}`, {
          headers: { authorization: `Basic ${btoa("admin:secret")}` },
        }),
      )
      const result = Schema.decodeUnknownSync(UrlPage)(await response.json())
      received.push(...result.items.map((item) => item.id))
      after = result.next
    }
    expect(received).toEqual([...ids].sort())
    expect(after).toBeNull()
  })

  test("async transformations are memoized independently of presentation limits", async () => {
    let calls = 0
    const enrichment = transform(
      async (item, _source, { signal }) => {
        expect(signal.aborted).toBe(false)
        calls++
        return { ...item, title: `Reviewed: ${item.title}` }
      },
      { id: "enrichment", revision: "1" },
    )
    const { feed, state } = fixture([enrichment])
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    expect((await render(feed, url.id, 1)).body).toContain("Reviewed: Original")
    state.time += 2_000
    expect((await render(feed, url.id, 2)).body).toContain("Reviewed: Older")
    expect(calls).toBe(2)
  })

  test("additional renderer plugins work through the HTTP contract", async () => {
    const titles = definePlugin({
      id: "titles",
      version: "1",
      renderers: [
        {
          id: "titles.json",
          revision: "1",
          contentType: "application/json",
          render: (document) =>
            Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))(
              document.items.map((item) => item.title),
            ),
        },
      ],
    })
    const { feed } = fixture([titles])
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const response = await feed.handler(
      new Request(`https://feedbrew.test/f/${url.id}/titles.json`, {
        headers: { authorization: `Basic ${btoa("admin:secret")}` },
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/json")
    expect(await response.json()).toEqual(["Original", "Older"])
  })

  test("caches fetches and dropped items; applies limit after filtering", async () => {
    const { feed, state } = fixture()
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const first = await render(feed, url.id, 1)
    expect(first.body).toContain("Original")
    expect(first.body).not.toContain("hidden")
    expect(first.body).not.toContain("<title><![CDATA[Older]]></title>")
    state.time += 2_000
    expect((await render(feed, url.id, 2)).body).toContain("<title><![CDATA[Older]]></title>")
    expect(state.requests).toBe(1)
    expect(state.transforms).toBe(3)
  })

  test("revalidates on demand and keeps last-good data during failure", async () => {
    const { feed, state } = fixture()
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const first = await render(feed, url.id)
    state.time += 61_000
    state.failure = true
    expect((await render(feed, url.id)).body).toBe(first.body)
    state.time += 31_000
    state.failure = false
    state.title = "Changed"
    expect((await render(feed, url.id)).body).toContain("Changed")
    expect(state.requests).toBe(3)
    expect(state.transforms).toBe(4)
  })

  test("URL membership invalidates aggregate snapshots", async () => {
    const { feed } = fixture()
    expect((await render(feed, "reading")).body).not.toContain("<item>")
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    expect((await render(feed, "reading")).body).toContain("Original")
    await feed.api.deleteUrl(principal, url.id)
    expect((await render(feed, "reading")).body).not.toContain("<item>")
    await expect(render(feed, url.id)).rejects.toThrow("Feed not found")
  })

  test("callers reuse the same canonical source and retrieval cache", async () => {
    const { feed, state } = fixture()
    const other: Principal = { ...principal, subject: "other" }
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    expect(await feed.api.createUrl(other, { url: "https://example.com/one" })).toEqual(url)
    expect(await feed.api.listUrls(other)).toHaveLength(1)
    expect(await feed.api.getUrl(other, url.id)).toEqual(url)
    expect(await feed.api.createUrl(principal, { url: url.url })).toEqual(url)
    await render(feed, url.id)
    state.time += 2_000
    await feed.api.render(other, {
      id: url.id,
      format: "rss.xml",
      selfUrl: `https://feedbrew.test/f/${url.id}/rss.xml`,
      limit: 100,
    })
    expect(state.requests).toBe(1)
  })

  test("explicit source selections have separate feed snapshots and shared raw content", async () => {
    const { feed, state } = fixture([create({ id: "combined", filter: () => true })])
    const one = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const two = await feed.api.createUrl(principal, { url: "https://example.com/two" })
    const input = {
      id: "combined",
      format: "rss.xml",
      selfUrl: "https://feedbrew.test/f/combined/rss.xml",
      limit: 100,
    }
    const first = await feed.api.render(principal, { ...input, sourceIds: [one.id] })
    const second = await feed.api.render(principal, { ...input, sourceIds: [two.id] })
    expect(first.body).toContain("https://example.com/one/30")
    expect(first.body).not.toContain("https://example.com/two/30")
    expect(second.body).toContain("https://example.com/two/30")
    expect(second.body).not.toContain("https://example.com/one/30")
    expect((await feed.api.render(principal, { ...input, sourceIds: [] })).body).not.toContain(
      "<item>",
    )
    expect((await feed.api.render(principal, { ...input, sourceIds: [one.id] })).body).toBe(
      first.body,
    )
    expect(state.requests).toBe(2)
    await expect(feed.api.render(principal, { ...input, sourceIds: ["missing"] })).rejects.toThrow(
      "Selected URL not found",
    )
  })

  test("same-request bursts share a successful computation", async () => {
    const { feed, state } = fixture()
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const results = await Promise.all([
      render(feed, url.id),
      render(feed, url.id),
      render(feed, url.id),
    ])
    expect(new Set(results.map((result) => result.etag)).size).toBe(1)
    expect(state.requests).toBe(1)
    expect(state.transforms).toBe(3)
  })

  test("feeds are public by default while URL management requires authentication", async () => {
    const { feed } = fixture()
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const path = `https://feedbrew.test/f/${url.id}/rss.xml`
    const response = await feed.handler(new Request(path))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toStartWith("public,")
    expect(
      (
        await feed.handler(
          new Request(path, { headers: { "if-none-match": response.headers.get("etag")! } }),
        )
      ).status,
    ).toBe(304)
    expect(
      (await feed.handler(new Request("https://feedbrew.test/f/reading/rss.xml"))).status,
    ).toBe(200)
    expect((await feed.handler(new Request(`https://feedbrew.test/f/${url.id}`))).status).toBe(302)
    expect((await feed.api.getFeed(anonymous, url.id)).visibility).toBe("public")
    expect((await feed.handler(new Request("https://feedbrew.test/api/urls"))).status).toBe(401)
    await expect(feed.api.createUrl(anonymous, { url: "https://example.com/two" })).rejects.toThrow(
      "cannot perform",
    )
    expect(
      (await feed.handler(new Request("https://feedbrew.test/api/tokens", { method: "POST" })))
        .status,
    ).toBe(404)
    expect(
      (
        await feed.handler(
          new Request("https://feedbrew.test/api/tokens/old", { method: "DELETE" }),
        )
      ).status,
    ).toBe(404)
  })

  test.each(["rss.xml", "matter.xml"])(
    "private feeds protect rendering, redirects, and cached reads (%s)",
    async (format) => {
      const { feed, state } = fixture([
        matter(),
        sources({ visibility: "private" }),
        create({ id: "private", filter: () => true, visibility: "private" }),
      ])
      const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
      const path = `https://feedbrew.test/f/${url.id}/${format}`
      const denied = await feed.handler(new Request(path))
      expect(denied.status).toBe(401)
      expect(denied.headers.get("www-authenticate")).toBe('Basic realm="feedbrew", charset="UTF-8"')
      expect((await feed.handler(new Request(`${path}?token=old`))).status).toBe(401)
      expect((await feed.handler(new Request(`https://feedbrew.test/f/${url.id}`))).status).toBe(
        401,
      )
      await expect(feed.api.getFeed(anonymous, url.id)).rejects.toThrow(
        "Authentication is required",
      )
      await expect(
        feed.api.render(anonymous, { id: url.id, format, selfUrl: path, limit: 10 }),
      ).rejects.toThrow("Authentication is required")
      expect(state.requests).toBe(0)
      const headers = { authorization: `Basic ${btoa("admin:secret")}` }
      const response = await feed.handler(new Request(path, { headers }))
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toStartWith("private,")
      expect(
        (await feed.handler(new Request(`https://feedbrew.test/f/private/${format}`, { headers })))
          .status,
      ).toBe(200)
      expect(
        (await feed.handler(new Request(`https://feedbrew.test/f/${url.id}`, { headers }))).status,
      ).toBe(302)
      const conditional = { "if-none-match": response.headers.get("etag")! }
      expect((await feed.handler(new Request(path, { headers: conditional }))).status).toBe(401)
      expect(
        (
          await feed.handler(
            new Request(path, {
              headers: { ...conditional, authorization: `Basic ${btoa("admin:wrong")}` },
            }),
          )
        ).status,
      ).toBe(401)
      expect(
        (await feed.handler(new Request(path, { headers: { ...headers, ...conditional } }))).status,
      ).toBe(304)
      expect(feed.openapi.components.securitySchemes).toEqual({
        basic: { type: "http", scheme: "basic" },
      })
    },
  )

  test.each([
    {
      name: "Bearer by default",
      auth: apiKey({ key: "secret" }),
      headers: { authorization: "bEaReR secret" },
      query: "",
      rejected: ["?api_key=secret", "?token=secret"],
    },
    {
      name: "opt-in query parameter",
      auth: apiKey({ key: "secret", query: "access_key" }),
      headers: {},
      query: "?access_key=secret",
      rejected: ["?access_key=", "?access_key=wrong", "?access_key=secret&access_key=wrong"],
    },
    {
      name: "custom header",
      auth: apiKey({ key: "secret", header: { name: "X-FeedBrew-Key" } }),
      headers: { "x-feedbrew-key": "secret" },
      query: "",
      rejected: ["?api_key=secret"],
    },
    {
      name: "custom header scheme",
      auth: apiKey({ key: "secret", header: { name: "authorization", scheme: "Key" } }),
      headers: { authorization: "Key secret" },
      query: "",
      rejected: ["?api_key=secret"],
    },
    {
      name: "query only",
      auth: apiKey({ key: "secret", header: false, query: "key" }),
      headers: {},
      query: "?key=secret",
      rejected: ["?api_key=secret"],
    },
  ])("API-key authentication: $name", async ({ auth, headers, query, rejected }) => {
    const { feed } = fixture([sources({ visibility: "private" })], auth)
    const base = "https://feedbrew.test"
    const created = await feed.handler(
      new Request(`${base}/api/urls${query}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: '{"url":"https://example.com/one"}',
      }),
    )
    expect(created.status).toBe(200)
    const url = Schema.decodeUnknownSync(UrlInfo)(await created.json())
    const path = `${base}/f/${url.id}/rss.xml`
    const response = await feed.handler(new Request(`${path}${query}`, { headers }))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toStartWith("private,")
    expect(
      (
        await feed.handler(
          new Request(`${path}${query}`, {
            headers: { ...headers, "if-none-match": response.headers.get("etag")! },
          }),
        )
      ).status,
    ).toBe(304)
    const redirect = await feed.handler(new Request(`${base}/f/${url.id}${query}`, { headers }))
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get("location")).toBe(`${path}${query}`)
    expect(redirect.headers.get("cache-control")).toBe("no-store")
    const denied = await feed.handler(new Request(path))
    expect(denied.status).toBe(401)
    expect(denied.headers.get("www-authenticate")).toBe(auth.challenge!)
    for (const suffix of rejected) {
      expect((await feed.handler(new Request(`${path}${suffix}`))).status).toBe(401)
      expect((await feed.handler(new Request(`${base}/api/urls${suffix}`))).status).toBe(401)
    }
    const spec = feed.openapi
    expect(spec.components.securitySchemes).toEqual(auth.security!)
    expect(spec.paths["/api/urls"]?.get?.security).toEqual(
      Object.keys(auth.security!).map((name) => ({ [name]: [] })),
    )
    expect(spec.paths["/f/{id}/{format}"]?.get?.security).toContainEqual({})
    expect(spec.paths["/api/tokens"]).toBeUndefined()
    expect(JSON.stringify(spec)).not.toContain("secret")
    expect(await (await feed.handler(new Request(`${base}/openapi.json`))).json()).toEqual(spec)
  })

  test("invalid supplied API keys fail on public feeds; a bad header cannot fall back to a query key", async () => {
    const { feed } = fixture([], apiKey({ key: "secret", query: "key" }))
    const path = "https://feedbrew.test/f/reading/rss.xml"
    expect((await feed.handler(new Request(path))).status).toBe(200)
    for (const authorization of ["Bearer wrong", "Basic secret", "Bearer"]) {
      expect(
        (await feed.handler(new Request(`${path}?key=secret`, { headers: { authorization } })))
          .status,
      ).toBe(401)
    }
    expect((await feed.handler(new Request(`${path}?key=wrong`))).status).toBe(401)
    expect(
      (await feed.handler(new Request(`${path}?key=secret`))).headers.get("cache-control"),
    ).toStartWith("private,")
  })

  test("API accepts only URLs, generates links, and honors ETags", async () => {
    const { feed } = fixture()
    const headers = {
      authorization: `Basic ${btoa("admin:secret")}`,
      "content-type": "application/json",
    }
    const invalid = await feed.handler(
      new Request("https://feedbrew.test/api/urls", {
        method: "POST",
        headers,
        body: '{"url":"https://example.com/one","name":"Custom"}',
      }),
    )
    expect(invalid.status).toBe(400)
    const response = await feed.handler(
      new Request("https://feedbrew.test/api/urls", {
        method: "POST",
        headers,
        body: '{"url":"https://example.com/one"}',
      }),
    )
    expect(response.status).toBe(200)
    const record = Schema.decodeUnknownSync(UrlInfo)(await response.json())
    expect(record.feeds.some((feed) => feed.formats[0]?.path === `/f/${record.id}/rss.xml`)).toBe(
      true,
    )
    const url = `https://feedbrew.test/f/${record.id}/rss.xml`
    const first = await feed.handler(new Request(url, { headers }))
    const etag = first.headers.get("etag")!
    const conditional = await feed.handler(
      new Request(url, { headers: { ...headers, "if-none-match": `W/${etag}` } }),
    )
    expect(conditional.status).toBe(304)
    expect(await conditional.text()).toBe("")
    expect((await feed.handler(new Request(`${url}?limit=0`, { headers }))).status).toBe(400)
    expect(
      (
        await feed.handler(
          new Request(`https://feedbrew.test/api/urls/${record.id}`, {
            method: "PATCH",
            headers,
            body: "{}",
          }),
        )
      ).status,
    ).toBe(404)
  })

  test("a cold failing transformation fails rather than publishing unfiltered items", async () => {
    const broken = definePlugin({
      id: "broken",
      version: "1",
      transforms: [
        {
          id: "broken",
          revision: "1",
          matches: () => true,
          apply: () => Effect.fail(new UpstreamError({ message: "Classifier unavailable" })),
        },
      ],
    })
    const { feed } = fixture([broken])
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    await expect(render(feed, url.id)).rejects.toThrow("Classifier unavailable")
  })
})
