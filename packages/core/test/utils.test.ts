import { expect, test } from "bun:test"
import { Effect } from "effect"
import { NotFound, RateLimited, UpstreamError } from "../src/errors.ts"
import type { EveryRssError } from "../src/errors.ts"
import { definePlugin } from "../src/plugin.ts"
import type { PluginContext, Provider } from "../src/plugin.ts"
import { toEffect } from "../src/async.ts"
import { fallback, loadBalancer } from "../src/utils.ts"
import { fakeHttp } from "./fixtures.ts"

/** A backend answering with its name, or failing with whatever `errors` holds for it next. */
function backend(name: string, log: string[], errors: EveryRssError[] = []) {
  const provider: Provider = {
    id: "test",
    matches: () => true,
    ref: () => undefined,
    url: () => undefined,
    resolve: () =>
      Effect.suspend(() => {
        log.push(name)
        const error = errors.shift()
        return error
          ? Effect.fail(error)
          : Effect.succeed({ key: name, url: "", name, image: null })
      }),
    fetch: () => Effect.succeed({ items: [] }),
  }
  return definePlugin({ id: name, providers: [provider] })
}

let clock = 0
const http = fakeHttp(() => undefined).http
const context: PluginContext = {
  http,
  get: (url) => Effect.runPromise(http.get(url)),
  now: Effect.sync(() => clock),
}
const resolveWith = (plugin: ReturnType<typeof fallback>) => {
  const provider = plugin.providers?.[0]
  if (!provider) throw new Error("no provider")
  return Effect.runPromise(
    Effect.result(toEffect(provider.resolve(new URL("https://test.example"), context), "resolve")),
  )
}

test("fallback() moves to the next backend on upstream failures, but stops on a missing channel", async () => {
  const log: string[] = []
  const chain = fallback([
    backend("a", log, [new UpstreamError({ message: "down" })]),
    backend("b", log),
  ])
  expect(await resolveWith(chain)).toMatchObject({ success: { key: "b" } })
  const missing = fallback([
    backend("c", log, [new NotFound({ message: "gone" })]),
    backend("d", log),
  ])
  expect(await resolveWith(missing)).toMatchObject({ failure: { _tag: "NotFound" } })
  expect(log).toEqual(["a", "b", "c"])
})

test("fallback() skips a rate-limited backend until its cooldown ends, and retries the chain", async () => {
  const log: string[] = []
  const chain = fallback(
    [
      backend("a", log, [new RateLimited({ message: "slow down", retryAfter: 1000 })]),
      backend("b", log, [new UpstreamError({ message: "down" })]),
    ],
    { retryCount: 1, retryDelay: 0 },
  )
  clock = 0
  // a is cooling down on the retry, so only b runs again, and succeeds.
  expect(await resolveWith(chain)).toMatchObject({ success: { key: "b" } })
  expect(log).toEqual(["a", "b", "b"])
  clock = 2000
  await resolveWith(chain)
  expect(log.at(-1)).toBe("a")
})

test("loadBalancer() starts each request with the next backend, and nests with fallback()", async () => {
  const log: string[] = []
  const balanced = loadBalancer([backend("a", log), backend("b", log)])
  await resolveWith(balanced)
  await resolveWith(balanced)
  await resolveWith(balanced)
  expect(log).toEqual(["a", "b", "a"])

  const nested = fallback([
    loadBalancer([
      backend("x", log, [new UpstreamError({ message: "down" })]),
      backend("y", log, [new UpstreamError({ message: "down" })]),
    ]),
    backend("z", log),
  ])
  log.length = 0
  expect(await resolveWith(nested)).toMatchObject({ success: { key: "z" } })
  expect(log).toEqual(["x", "y", "z"])
})

test("Backends must each add one provider with the same id", () => {
  const other = definePlugin({
    id: "other",
    providers: [{ ...backend("o", []).providers[0], id: "elsewhere" }],
  })
  expect(() => fallback([backend("a", []), other])).toThrow("share one provider id")
  expect(() => loadBalancer([])).toThrow("at least one backend")
})
