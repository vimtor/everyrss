import { afterEach, describe, expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { definePlugin, filter, Http, transform, UpstreamError, UrlInfo } from "@myfeed/core"
import type { FetchedItem, Plugin, Principal, Source } from "@myfeed/core"
import { httpBasic } from "@myfeed/auth/http-basic"
import { aggregator } from "@myfeed/plugin/aggregator"
import { rss } from "@myfeed/plugin/rss"
import { memory } from "@myfeed/storage/memory"
import { createMyFeed } from "../src/index.ts"
import type { MyFeed } from "../src/index.ts"

const principal: Principal = { subject: "admin", role: "admin" }
const instances: MyFeed[] = []
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.dispose()))
})

function fixture(extra: readonly Plugin[] = []) {
  const state = { time: 1_000_000, requests: 0, transforms: 0, failure: false, title: "Original" }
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
              Effect.succeed({
                upstreamKey: url.pathname,
                url: url.toString(),
                name: url.pathname.slice(1),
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
  const feed = createMyFeed({
    storage: memory(),
    auth: httpBasic({ username: "admin", password: "secret" }),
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
      aggregator({ id: "reading", filter: (source) => source.url.endsWith("/one") }),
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

const render = (feed: MyFeed, id: string, limit = 100) =>
  feed.api.render(principal, {
    id,
    format: "rss.xml",
    selfUrl: `https://myfeed.test/f/${id}/rss.xml`,
    limit,
  })

describe("URL and feed engine", () => {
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
      new Request(`https://myfeed.test/f/${url.id}/titles.json`, {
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
    expect(first.body).not.toContain("<title>Older</title>")
    state.time += 2_000
    expect((await render(feed, url.id, 2)).body).toContain("<title>Older</title>")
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
      selfUrl: `https://myfeed.test/f/${url.id}/rss.xml`,
      limit: 100,
    })
    expect(state.requests).toBe(1)
  })

  test("explicit source selections have separate feed snapshots and shared raw content", async () => {
    const { feed, state } = fixture([aggregator({ id: "combined", filter: () => true })])
    const one = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const two = await feed.api.createUrl(principal, { url: "https://example.com/two" })
    const input = {
      id: "combined",
      format: "rss.xml",
      selfUrl: "https://myfeed.test/f/combined/rss.xml",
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

  test("HTTP and in-process operations share policy; read tokens are revocable and feed-scoped", async () => {
    const { feed } = fixture()
    const url = await feed.api.createUrl(principal, { url: "https://example.com/one" })
    const path = `https://myfeed.test/f/${url.id}/rss.xml`
    expect((await feed.handler(new Request(path))).status).toBe(401)
    const grant = await feed.api.createReadToken(principal, url.id)
    expect((await feed.handler(new Request(`${path}?token=${grant.token}`))).status).toBe(200)
    expect(
      (
        await feed.handler(
          new Request(`https://myfeed.test/f/reading/rss.xml?token=${grant.token}`),
        )
      ).status,
    ).toBe(403)
    const reader: Principal = {
      subject: grant.id,
      role: "reader",
      feedId: url.id,
    }
    await expect(feed.api.createUrl(reader, { url: "https://example.com/two" })).rejects.toThrow(
      "cannot perform",
    )
    await feed.api.revokeReadToken(principal, grant.id)
    expect((await feed.handler(new Request(`${path}?token=${grant.token}`))).status).toBe(401)
  })

  test("API accepts only URLs, generates links, and honors ETags", async () => {
    const { feed } = fixture()
    const headers = {
      authorization: `Basic ${btoa("admin:secret")}`,
      "content-type": "application/json",
    }
    const invalid = await feed.handler(
      new Request("https://myfeed.test/api/urls", {
        method: "POST",
        headers,
        body: '{"url":"https://example.com/one","name":"Custom"}',
      }),
    )
    expect(invalid.status).toBe(400)
    const response = await feed.handler(
      new Request("https://myfeed.test/api/urls", {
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
    const url = `https://myfeed.test/f/${record.id}/rss.xml`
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
          new Request(`https://myfeed.test/api/urls/${record.id}`, {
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
