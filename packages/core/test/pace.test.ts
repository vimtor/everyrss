import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { pace } from "../src/pace.ts"
import { defineFeed, definePlugin } from "../src/plugin-core.ts"
import type { Plugin, Provider } from "../src/plugin-core.ts"
import type { Item, StoredSource } from "../src/schema.ts"
import { memoryStore } from "../src/store-core.ts"
import type { Store } from "../src/store-core.ts"
import { rss } from "../src/formats.ts"
import { fakeHttp, item } from "./fixtures.ts"

const hour = 3_600_000
const day = 24 * hour
const start = Date.UTC(2026, 11, 1)

/** Shows whose episodes are whatever `upstream` holds for them, kept up to 200. */
function podcasts() {
  const upstream = new Map<string, Item[]>()
  const provider: Provider = {
    id: "pod",
    retain: 200,
    matches: (url) => url.hostname === "pod.example",
    ref: (url) => url.pathname.slice(1) || undefined,
    url: (ref) => new URL(`https://pod.example/${ref}`),
    resolve: (url) =>
      Effect.succeed({ key: url.pathname.slice(1), url: url.href, name: "Show", image: null }),
    fetch: (source) => Effect.sync(() => ({ items: upstream.get(source.key) ?? [] })),
  }
  return { upstream, plugin: definePlugin({ id: "pod", providers: [provider] }) }
}

const episode = (show: string, number: number, publishedAt: number) =>
  item(`${show}${number}`, publishedAt, { kind: "episode" })

/** A weekly show's back catalog: `count` episodes, the last a week before `start`. */
const weekly = (show: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    episode(show, index, start - (count - index) * 7 * day),
  )

function setup(plugins: readonly Plugin[], store: Store = memoryStore()) {
  const shows = podcasts()
  const clock = { now: start }
  const make = (installed: readonly Plugin[]) =>
    createEngine({
      store,
      http: fakeHttp(() => undefined).http,
      plugins: [shows.plugin, ...installed, rss()],
      now: () => clock.now,
      limit: 200,
    })
  let engine = make(plugins)
  const sources = new Map<string, StoredSource>()
  /** Opens a show the first time, then refreshes it, answering the keys in its feed. */
  const refresh = async (show: string) => {
    const known = sources.get(show)
    const next = await Effect.runPromise(
      known === undefined ? engine.open("pod", show) : engine.refresh(known),
    )
    sources.set(show, next)
    return (next.feed ?? []).map((entry) => entry.key)
  }
  /** Adds episodes to a show upstream. */
  const publish = (show: string, ...episodes: Item[]) =>
    shows.upstream.set(show, [...(shows.upstream.get(show) ?? []), ...episodes])
  /** Starts a new engine on the same store, as a deploy does. */
  const deploy = (installed: readonly Plugin[] = plugins) => {
    engine = make(installed)
    sources.clear()
  }
  return { clock, refresh, publish, deploy, store, engine: () => engine }
}

/** `count` new episodes of a show, dated a minute apart from `at`, numbered from `from`. */
const batch = (show: string, from: number, count: number, at: number) =>
  Array.from({ length: count }, (_, index) => episode(show, from + index, at + index * 60_000))

test("A source's first fetch shows everything at once", async () => {
  const { refresh, publish } = setup([pace({ max: 3 })])
  publish("show", ...weekly("old", 10), ...batch("new", 0, 40, start - hour))
  expect(await refresh("show")).toHaveLength(50)
})

test("A show at its usual pace is never held back", async () => {
  const { clock, refresh, publish } = setup([pace({ max: 3, per: "1d" })])
  publish("show", ...weekly("old", 10))
  await refresh("show")
  for (let number = 0; number < 14; number++) {
    clock.now += day
    publish("show", episode("new", number, clock.now))
    expect((await refresh("show"))[0]).toBe(`new${number}`)
  }
  // Three on one day still fit.
  clock.now += day
  publish("show", ...batch("bonus", 0, 3, clock.now))
  expect((await refresh("show")).slice(0, 3)).toEqual(["bonus2", "bonus1", "bonus0"])
})

test("A busy channel's usual pace isn't a flood: the allowance grows with what it did before", async () => {
  const { clock, refresh, publish } = setup([pace()])
  // 20 videos in the 19 hours before it was added: about 25 a day, so up to 50 a day pass.
  publish(
    "news",
    ...Array.from({ length: 20 }, (_, index) => episode("old", index, start - index * hour)),
  )
  await refresh("news")
  let number = 0
  for (let hours = 0; hours < 3 * 24; hours++) {
    clock.now += hour
    publish("news", episode("new", number, clock.now), episode("new", number + 1, clock.now + 1))
    number += 2
    expect((await refresh("news")).slice(0, 2)).toEqual([`new${number - 1}`, `new${number - 2}`])
  }
})

test("A new show whose first episodes came out together still has a flood paced", async () => {
  const { clock, refresh, publish } = setup([pace()])
  // A trailer and the first episode, a minute apart, count as 4 a day at most, so up to 8 pass,
  // not the thousands a minute's gap would make them.
  publish("show", episode("launch", 0, start - day), episode("launch", 1, start - day + 60_000))
  await refresh("show")
  clock.now += hour
  publish("show", ...weekly("old", 100))
  expect(await refresh("show")).toHaveLength(2 + 8)
})

test("A flood drips in at max per per, newest first, keeping its dates, until it's all shown", async () => {
  const { clock, refresh, publish } = setup([pace({ max: 3, per: "1d" })])
  publish("show", ...weekly("old", 5))
  await refresh("show")
  clock.now += hour
  const flood = batch("flood", 0, 20, start - 3 * day)
  publish("show", ...flood)
  const shownFlood = async () => (await refresh("show")).filter((key) => key.startsWith("flood"))
  expect(await shownFlood()).toEqual(["flood19", "flood18", "flood17"])
  // Hourly refreshes show nothing more until a day has passed.
  for (let refreshes = 0; refreshes < 23; refreshes++) {
    clock.now += hour
    expect(await shownFlood()).toHaveLength(3)
  }
  clock.now += hour
  expect(await shownFlood()).toEqual([
    "flood19",
    "flood18",
    "flood17",
    "flood16",
    "flood15",
    "flood14",
  ])
  for (let days = 0; days < 5; days++) {
    clock.now += day
    await refresh("show")
  }
  expect(await shownFlood()).toHaveLength(20)
})

test("A flood that trickles in over several refreshes is still paced, and all of it appears", async () => {
  const { clock, refresh, publish } = setup([pace({ max: 3, per: "1d" })])
  publish("show", ...weekly("old", 10))
  await refresh("show")
  const shownAt: number[] = []
  let shown = 0
  const check = async () => {
    const feed = await refresh("show")
    const now = feed.filter((key) => key.startsWith("flood")).length
    for (let count = shown; count < now; count++) shownAt.push(clock.now)
    shown = now
  }
  // 6 on the first day, 59 over hourly refreshes the next, then 22.
  clock.now += day
  publish("show", ...batch("flood", 0, 6, clock.now))
  await check()
  for (let hours = 0; hours < 12; hours++) {
    clock.now += hour
    const count = hours < 11 ? 5 : 4
    publish("show", ...batch("flood", 6 + hours * 5, count, clock.now))
    await check()
  }
  clock.now += day
  publish("show", ...batch("flood", 65, 22, clock.now))
  await check()
  for (let hours = 0; hours < 40 * 24 && shown < 87; hours++) {
    clock.now += hour
    await check()
  }
  expect(shown).toBe(87)
  // Never more than 3 in any day.
  for (const [index, at] of shownAt.entries())
    expect(
      shownAt.filter((other, position) => position >= index && other < at + day).length,
    ).toBeLessThanOrEqual(3)
})

test("A new episode skips the queue: first once the flood stops, right away after", async () => {
  const { clock, refresh, publish } = setup([pace({ max: 3, per: "1d" })])
  publish("show", ...weekly("old", 5))
  await refresh("show")
  clock.now += hour
  publish("show", ...batch("flood", 0, 30, start - 2 * day))
  await refresh("show")
  // While it's still flooding, a new episode waits for the next turn, but goes first.
  clock.now += hour
  publish("show", episode("new", 0, clock.now))
  expect(await refresh("show")).not.toContain("new0")
  clock.now += day
  const next = await refresh("show")
  expect(next[0]).toBe("new0")
  expect(next.filter((key) => key.startsWith("flood"))).toHaveLength(5)
  // Once the flood is over, new episodes show at once while the backlog keeps dripping.
  clock.now += 2 * day
  await refresh("show")
  clock.now += hour
  publish("show", episode("new", 1, clock.now))
  expect((await refresh("show"))[0]).toBe("new1")
})

test("Adding the step to an existing feed hides nothing it already shows", async () => {
  const store = memoryStore()
  const { clock, refresh, publish, deploy } = setup([], store)
  publish("show", ...weekly("old", 5))
  await refresh("show")
  clock.now += hour
  publish("show", ...batch("flood", 0, 30, clock.now - day))
  expect(await refresh("show")).toHaveLength(35)
  deploy([pace({ max: 3 })])
  clock.now += hour
  expect(await refresh("show")).toHaveLength(35)
  clock.now += hour
  publish("show", episode("new", 0, clock.now))
  expect(await refresh("show")).toHaveLength(36)
})

test("A deploy keeps the queue: a fresh engine on the same store goes on dripping", async () => {
  const { clock, refresh, publish, deploy } = setup([pace({ max: 3, per: "1d" })])
  publish("show", ...weekly("old", 5))
  await refresh("show")
  clock.now += hour
  publish("show", ...batch("flood", 0, 20, start))
  expect(await refresh("show")).toHaveLength(8)
  deploy()
  clock.now += hour
  expect(await refresh("show")).toHaveLength(8)
  clock.now += day
  expect(await refresh("show")).toHaveLength(11)
})

test("In a custom feed, each source is paced on its own", async () => {
  const shows = podcasts()
  const clock = { now: start }
  const store = memoryStore()
  const engine = createEngine({
    store,
    http: fakeHttp(() => undefined).http,
    plugins: [
      shows.plugin,
      defineFeed({
        id: "mix",
        title: "Mix",
        sources: ["pod/a", "pod/b"],
        steps: [pace({ max: 3 })],
      }),
      rss(),
    ],
    now: () => clock.now,
    limit: 200,
  })
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
  shows.upstream.set("a", weekly("a", 5))
  shows.upstream.set("b", weekly("b", 5))
  const keys = async () => (await run(engine.feed("mix"))).items.map((entry) => entry.key)
  expect(await keys()).toHaveLength(10)
  clock.now += hour
  shows.upstream.set("a", [...weekly("a", 5), ...batch("flood", 0, 20, start)])
  shows.upstream.set("b", [...weekly("b", 5), episode("bnew", 0, start)])
  for (const show of ["a", "b"]) await run(engine.refresh(await run(engine.open("pod", show))))
  // The sources' own feeds aren't paced; in the mix, a's flood is and b's new episode isn't.
  expect((await run(engine.open("pod", "a"))).feed).toHaveLength(25)
  const mixed = await keys()
  expect(mixed.filter((key) => key.startsWith("flood"))).toEqual(["flood19", "flood18", "flood17"])
  expect(mixed).toContain("bnew0")
})

test("Transform.pace() checks its options when it's made", () => {
  expect(() => pace({ max: 0 })).toThrow("max of 1 or more")
  expect(() => pace({ max: 1.5 })).toThrow("max of 1 or more")
  expect(() => pace({ per: "soon" })).toThrow("doesn't understand soon")
  expect(() => pace({ per: 0 })).toThrow("doesn't understand 0")
})
