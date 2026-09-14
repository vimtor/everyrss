import { expect, test } from "bun:test"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { definePlugin, FeedDocument, Http, UpstreamError } from "@feedbrew/core"
import type { FetchState, SourceResult } from "@feedbrew/core"
import { apiKey } from "@feedbrew/auth/api-key"
import { create } from "@feedbrew/plugin/create"
import { fallback } from "@feedbrew/plugin/fallback"
import { json } from "@feedbrew/plugin/json"
import { rss } from "@feedbrew/plugin/rss"
import { memory } from "@feedbrew/storage/memory"
import { createFeedBrew } from "../src/index.ts"

const principal = { subject: "admin", role: "admin" } as const

function fixture() {
  const requests: { backend: string; validators: FetchState }[] = []
  const state = {
    now: 1_000_000,
    fail: false,
    requests,
  }
  const result: SourceResult = {
    items: [],
    image: { url: "https://example.com/source.png" },
    freshFor: 1_000,
    etag: "primary-etag",
    lastModified: undefined,
  }
  const response = { value: result }
  const realClock = Context.get(Context.empty(), Clock.Clock)
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => state.now,
    currentTimeMillis: Effect.sync(() => state.now),
    currentTimeNanosUnsafe: () => realClock.currentTimeNanosUnsafe(),
    currentTimeNanos: realClock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => realClock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: realClock.monotonicTimeNanos,
    sleep: (duration) => realClock.sleep(duration),
  }
  const backend = (id: string) =>
    definePlugin({
      id,
      version: "1",
      sources: [
        {
          id: "fixture",
          revision: "1",
          backends: [
            {
              id,
              revision: "1",
              matches: (url) => url.hostname === "example.com",
              resolve: (url) =>
                Effect.succeed({
                  upstreamKey: url.pathname,
                  url: url.toString(),
                  name: url.pathname,
                }),
              fetch: (_source, validators) =>
                Effect.gen(function* () {
                  state.requests.push({ backend: id, validators })
                  if (id === "primary" && state.fail)
                    return yield* new UpstreamError({ message: "Offline" })
                  return id === "primary"
                    ? response.value
                    : {
                        ...result,
                        image: { url: "https://example.com/fallback.png" },
                        etag: "fallback-etag",
                      }
                }),
            },
          ],
        },
      ],
    })
  const feed = createFeedBrew({
    storage: memory(),
    auth: apiKey({ key: "secret" }),
    clock,
    http: Layer.succeed(Http, { get: () => Effect.die("Unexpected HTTP") }),
    plugins: [
      fallback([backend("primary"), backend("secondary")]),
      json(),
      rss(),
      create({ id: "combined", filter: () => true }),
      create({
        id: "branded",
        filter: () => true,
        image: { url: "https://example.com/custom.png" },
      }),
    ],
  })
  return {
    feed,
    state,
    response,
    register: (name: string) =>
      feed.api.createUrl(principal, { url: `https://example.com/${name}` }),
    read: async (id: string) => {
      const rendered = await feed.api.render(principal, {
        id,
        format: "feed.json",
        limit: 50,
        selfUrl: `https://feedbrew.test/f/${id}/feed.json`,
      })
      return Schema.decodeUnknownSync(FeedDocument)(JSON.parse(rendered.body))
    },
  }
}

test("empty single-source feeds inherit cached artwork; aggregate branding is explicit", async () => {
  const { feed, state, register, read } = fixture()
  try {
    const first = await register("first")
    const document = await read(first.id)
    expect(document.items).toEqual([])
    expect(document.image).toEqual({ url: "https://example.com/source.png" })
    const xml = await feed.api.render(principal, {
      id: first.id,
      format: "rss.xml",
      limit: 50,
      selfUrl: `https://feedbrew.test/f/${first.id}/rss.xml`,
    })
    expect(xml.body).toContain("<image><url>https://example.com/source.png</url>")
    expect((await read("combined")).image).toEqual(document.image)
    expect((await read("branded")).image).toEqual({ url: "https://example.com/custom.png" })
    expect(state.requests).toHaveLength(1)
    await register("second")
    expect((await read("combined")).image).toBeUndefined()
    expect((await read("branded")).image).toEqual({ url: "https://example.com/custom.png" })
    expect(state.requests).toHaveLength(2)
  } finally {
    await feed.dispose()
  }
})

test("304 retains, replaces or clears artwork independently of items; full omission clears it", async () => {
  const { feed, state, response, register, read } = fixture()
  try {
    const source = await register("first")
    const first = await read(source.id)
    response.value = { items: null, freshFor: 1_000, etag: undefined, lastModified: undefined }
    state.now += 2_000
    expect(await read(source.id)).toEqual(first)
    expect(state.requests.at(-1)?.validators.etag).toBe("primary-etag")
    response.value = { ...response.value, image: { url: "https://example.com/new.png" } }
    state.now += 2_000
    expect((await read(source.id)).image).toEqual({ url: "https://example.com/new.png" })
    response.value = { ...response.value, image: null }
    state.now += 2_000
    expect((await read(source.id)).image).toBeUndefined()
    response.value = { ...response.value, image: first.image! }
    state.now += 2_000
    expect((await read(source.id)).image).toEqual(first.image)
    response.value = { items: [], freshFor: 1_000, etag: undefined, lastModified: undefined }
    state.now += 2_000
    expect((await read(source.id)).image).toBeUndefined()
  } finally {
    await feed.dispose()
  }
})

test("fallback publishes the winning backend artwork and never reuses another backend's validators", async () => {
  const { feed, state, register, read } = fixture()
  try {
    const source = await register("first")
    state.fail = true
    expect((await read(source.id)).image).toEqual({ url: "https://example.com/fallback.png" })
    state.now += 2_000
    state.fail = false
    expect((await read(source.id)).image).toEqual({ url: "https://example.com/source.png" })
    expect(state.requests.at(-1)).toEqual({
      backend: "primary",
      validators: { etag: undefined, lastModified: undefined, items: [] },
    })
  } finally {
    await feed.dispose()
  }
})
