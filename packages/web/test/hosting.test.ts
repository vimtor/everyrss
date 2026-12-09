import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Clock, Effect } from "effect"
import { Engine, Format, Plugin, Transform } from "everyrss/effect"
import type { Item } from "everyrss/effect"
import { hosting } from "../src/hosting.ts"

const hour = 3_600_000
const day = 24 * hour
const start = Date.UTC(2026, 11, 1)

const episode = (show: string, number: number, publishedAt: number): Item => ({
  key: `pod:${show}-${number}`,
  url: `https://pod.example/${show}/${number}`,
  title: `${show} ${number}`,
  description: "",
  author: show,
  publishedAt,
  duration: null,
  image: null,
  kind: "episode",
  metadata: {},
})

/** bun:sqlite behind the parts of D1's interface hosting uses. */
function d1(db: Database) {
  interface Statement {
    bind(...values: unknown[]): Statement
    all(): Promise<{ results: unknown[] }>
    run(): Promise<object>
  }
  const statement = (query: string, values: unknown[] = []): Statement => ({
    bind: (...next) => statement(query, next),
    all: async () => ({ results: db.query(query).all(...(values as never[])) }),
    run: async () => {
      db.query(query).run(...(values as never[]))
      return {}
    },
  })
  return {
    prepare: (query: string) => statement(query),
    batch: async (statements: Statement[]) =>
      db.transaction(() => statements.map((entry) => entry.run()))(),
  } as unknown as D1Database
}

/** everyrss.com's hosting on SQLite, with shows of episodes and a clock the test moves. */
async function site() {
  const db = new Database(":memory:")
  db.run("PRAGMA foreign_keys = ON")
  for (const file of ["0001_schema", "0002_links", "0003_validators", "0004_youtube_handles"])
    db.run(await Bun.file(new URL(`../migrations/${file}.sql`, import.meta.url)).text())
  const database = hosting(d1(db))
  const clock = { now: start }
  const shows = new Map<string, Item[]>()
  const engine = Engine.create({
    store: database.store,
    now: () => clock.now,
    plugins: [
      Plugin.define({
        id: "pod",
        providers: [
          {
            id: "pod",
            matches: () => true,
            ref: (url) => url.pathname.slice(1),
            url: (ref) => new URL(`https://pod.example/${ref}`),
            resolve: (url) =>
              Effect.succeed({
                key: url.pathname.slice(1),
                url: url.href,
                name: "Show",
                image: null,
              }),
            fetch: (source) => Effect.sync(() => ({ items: shows.get(source.key) ?? [] })),
          },
        ],
      }),
      Transform.pace(),
      Format.rss(),
    ],
  })
  const time: Clock.Clock = {
    currentTimeMillisUnsafe: () => clock.now,
    currentTimeMillis: Effect.sync(() => clock.now),
    currentTimeNanosUnsafe: () => BigInt(clock.now) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(clock.now) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(clock.now) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(clock.now) * 1_000_000n),
    sleep: () => Effect.void,
  }
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(Clock.Clock, time)))
  /** A cron run, as the Worker's: refresh what's due, then evict. */
  const cron = async () => {
    for (const source of await run(database.due(clock.now, 10, 15 * 60_000)))
      await run(Effect.ignore(engine.refresh(source)))
    await run(database.evict(clock.now - 30 * day, clock.now))
  }
  /** A feed request: open the show and mark it read. */
  const read = async (show: string) => {
    const source = await run(engine.open("pod", show))
    await run(database.read(source.id, clock.now))
    return (source.feed ?? []).map((entry) => entry.key)
  }
  const results = () =>
    (db.query("SELECT key FROM results ORDER BY key").all() as { key: string }[]).map(
      (row) => row.key,
    )
  const publish = (show: string, ...items: Item[]) =>
    shows.set(show, [...(shows.get(show) ?? []), ...items])
  return { clock, cron, read, results, publish, run, database }
}

/** A show's back catalog uploaded again: `count` old episodes three days apart. */
const backCatalog = (show: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    episode(show, 100 + index, start - 400 * day + index * 3 * day),
  )

test("A show that's quiet for over a month keeps its pace state, so a flood after is still paced", async () => {
  const { clock, cron, read, results, publish } = await site()
  publish(
    "show",
    ...Array.from({ length: 5 }, (_, index) =>
      episode("show", index, start - (5 - index) * 7 * day),
    ),
  )
  await read("show")
  // Read daily and refreshed hourly for a month with nothing new, so its state never changes,
  // until the run that evicts step results older than a month.
  for (let hours = 1; hours <= 30 * 24 + 1; hours++) {
    clock.now += hour
    await cron()
    if (hours % 24 === 0) await read("show")
  }
  expect(results()).toEqual(["pace/pace@1#pod:show"])
  // Then it uploads its back catalog again, before its next refresh.
  publish("show", ...backCatalog("show", 60))
  clock.now += 2 * hour
  await cron()
  // The 5 it had, and the default 5 of the 60.
  expect(await read("show")).toHaveLength(10)
})

test("An evicted source's step state goes with it, while old step results still expire", async () => {
  const { clock, cron, read, results, publish, run, database } = await site()
  publish("kept", episode("kept", 0, start - day))
  publish("gone", episode("gone", 0, start - day))
  await read("kept")
  await read("gone")
  await run(database.store.putResults(new Map([["expensive@1/pod:kept-0", "{}"]])))
  for (let days = 1; days <= 31; days++) {
    clock.now += day
    await cron()
    await read("kept")
  }
  // Nobody read "gone" in 30 days: it's evicted with its state. "kept" keeps its own, and the
  // month-old result of an expensive step expires as before.
  expect(results()).toEqual(["pace/pace@1#pod:kept"])
})
