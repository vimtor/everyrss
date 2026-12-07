import { Effect } from "effect"
import { createEngine } from "./promise-engine.ts"
import type { Http, HttpReply } from "./http.ts"
import type { Plugin } from "./plugin-core.ts"
import { memoryStore } from "./store-core.ts"
import type { Store } from "./store-core.ts"

/** What a route gets about the request. */
export interface TestRequest {
  readonly method: string
  readonly body?: string
  /** Lowercased names, as the real client gives them. */
  readonly headers: Record<string, string>
}

/** Answers a request, or returns undefined so the next route is tried. */
export type Reply = (url: URL, request: TestRequest) => HttpReply | undefined

/**
 * A route: a URL prefix or RegExp and what it answers, or a function that answers a request
 * itself. The first route that answers wins; unanswered requests get a 404.
 */
export type Route = readonly [string | RegExp, HttpReply | Reply] | Reply

/** A reply with a body, status and headers, for a route to return. */
export const reply = (
  text: string,
  status = 200,
  headers: Record<string, string> = {},
): HttpReply => ({ status, url: "", headers, text })

const matches = (pattern: string | RegExp, url: URL) => {
  if (typeof pattern === "string") return url.href.startsWith(pattern)
  pattern.lastIndex = 0
  return pattern.test(url.href)
}

/** Header names as the real client exposes them: lowercased. */
const lower = (headers: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))

const bodiless = (status: number) => status === 204 || status === 205 || status === 304

const answered = (url: string, response: HttpReply | undefined): HttpReply => {
  const found = response ?? reply("", 404)
  return {
    ...found,
    url: found.url === "" ? url : found.url,
    headers: lower(found.headers),
    text: bodiless(found.status) ? "" : found.text,
  }
}

const router = (routes: readonly Route[] | Reply): Reply => {
  if (typeof routes === "function") return routes
  return (url, request) => {
    for (const route of routes) {
      if (typeof route === "function") {
        const answered = route(url, request)
        if (answered !== undefined) return answered
        continue
      }
      const [pattern, answer] = route
      if (!matches(pattern, url)) continue
      const answered = typeof answer === "function" ? answer(url, request) : answer
      if (answered !== undefined) return answered
    }
    return undefined
  }
}

/**
 * HTTP that answers from routes and records every request, as `requests` entries like
 * `"GET https://example.com/page"`. Use `http` with an Effect engine or `fetch` with a Promise one.
 */
export function fakeHttp(routes: readonly Route[] | Reply = []) {
  const route = router(routes)
  const requests: string[] = []
  const answer = (url: string, method: string, headers: Record<string, string>, body?: string) => {
    requests.push(`${method} ${url}`)
    const request = { method, headers: lower(headers), ...(body === undefined ? {} : { body }) }
    return answered(url, route(new URL(url), request))
  }
  const http: Http = {
    get: (url, headers = {}) => Effect.sync(() => answer(url, "GET", { ...headers })),
    post: (url, body, headers = {}) => Effect.sync(() => answer(url, "POST", { ...headers }, body)),
  }
  const fetch = (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET"
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const body = typeof init.body === "string" ? init.body : undefined
    const response = answer(input, method, headers, body)
    // Response refuses any body for these, even an empty one.
    return Promise.resolve(
      new Response(bodiless(response.status) ? null : response.text, {
        status: response.status,
        headers: response.headers,
      }),
    )
  }
  return { http, fetch, requests }
}

export interface TestEngineOptions {
  readonly plugins: readonly Plugin[]
  /** Routes answering upstream requests: see `fakeHttp()`. */
  readonly routes: readonly Route[] | Reply
  /** Default: a new `memoryStore()`. */
  readonly store?: Store
  readonly now?: () => number
  /** Items per feed, newest first. Default: 50. */
  readonly limit?: number
}

/**
 * An engine wired to fake HTTP, for tests: `engine.open()` and `engine.render()` return Promises as
 * usual, `engine.requests` lists what was fetched, and `engine.effect` is the Effect engine.
 */
export function testEngine(options: TestEngineOptions) {
  const store = options.store ?? memoryStore()
  const fake = fakeHttp(options.routes)
  const engine = createEngine({
    plugins: options.plugins,
    store,
    fetch: fake.fetch,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  })
  return { ...engine, http: fake.http, fetch: fake.fetch, requests: fake.requests, store }
}

export type TestEngine = ReturnType<typeof testEngine>

export { memoryStore }
export type { HttpReply }
export type { Store }
