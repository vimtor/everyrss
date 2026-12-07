import { Database } from "bun:sqlite"
import { PGlite } from "@electric-sql/pglite"
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { definePlugin } from "../src/plugin-core.ts"
import type { StoredSource } from "../src/schema.ts"
import { d1Store, postgresSchema, postgresStore, schema } from "../src/store-core.ts"
import type {
  PostgresClient,
  SqlDatabase,
  SqlStatement,
  SqlValue,
  Store,
} from "../src/store-core.ts"
import { item } from "./fixtures.ts"

interface TestOptions {
  readonly columns?: (source: StoredSource) => {
    readonly insert?: Readonly<Record<string, SqlValue>>
    readonly update?: Readonly<Record<string, SqlValue>>
  }
  readonly available?: string
}

interface TestDatabase {
  store(): Store
  exec(sql: string): Promise<void>
  one(sql: string): Promise<object | undefined>
}

/** bun:sqlite behind D1's interface, the way someone would self-host without Cloudflare. */
async function sqlite(options: TestOptions = {}): Promise<TestDatabase> {
  const raw = new Database(":memory:")
  raw.exec(schema)
  const statement = (sql: string, values: SqlValue[] = []): SqlStatement => ({
    bind: (...next) => statement(sql, next),
    // SAFETY: bun:sqlite returns one plain object per row, which d1Store parses with a schema.
    all: async () => ({ results: raw.query(sql).all(...values) as object[] }),
    run: async () => raw.query(sql).run(...values),
  })
  const db: SqlDatabase = {
    prepare: (sql) => statement(sql),
    batch: async (statements) => Promise.all(statements.map((entry) => entry.run())),
  }
  return {
    store: () => d1Store(db, options),
    exec: async (sql) => {
      raw.exec(sql)
    },
    one: async (sql) => raw.query(sql).get() as object | undefined,
  }
}

/** PGlite, a Postgres engine in WebAssembly, with the same minimal client the drivers adapt to. */
async function postgres(options: TestOptions = {}): Promise<TestDatabase> {
  const db = new PGlite()
  await db.exec(postgresSchema)
  const client: PostgresClient = async (query, values) => {
    const result = values === undefined ? await db.query(query) : await db.query(query, values)
    // SAFETY: PGlite returns one plain object per row, which postgresStore parses with a schema.
    return result.rows as object[]
  }
  return {
    store: () => postgresStore(client, options),
    exec: (sql) => db.exec(sql).then(() => undefined),
    one: async (sql) => (await db.query(sql)).rows[0] as object | undefined,
  }
}

const plugin = definePlugin({
  id: "test",
  providers: [
    {
      id: "test",
      matches: () => true,
      ref: () => "one",
      url: () => new URL("https://test.example/c/one"),
      resolve: () =>
        Effect.succeed({ key: "one", url: "https://test.example", name: "One", image: null }),
      fetch: () => Effect.succeed({ items: [item("a", 1)], validators: { page: "v1" } }),
    },
  ],
})

const stores: readonly [string, (options?: TestOptions) => Promise<TestDatabase>][] = [
  ["d1Store", sqlite],
  ["postgresStore", postgres],
]

for (const [name, create] of stores) {
  test(`${name} keeps sources, aliases and validators`, async () => {
    const db = await create()
    const engine = createEngine({ store: db.store(), plugins: [plugin, rss()] })
    await Effect.runPromise(engine.open("test", "one"))
    // A second engine on the same database reads it back without fetching again.
    const again = createEngine({ store: db.store(), plugins: [plugin, rss()] })
    const source = await Effect.runPromise(again.open("test", "one"))
    expect(source).toMatchObject({ id: "test:one", name: "One", validators: { page: "v1" } })
    expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])
  })

  test(`${name} saves extra columns and hides rows that aren't available`, async () => {
    const db = await create({
      available: "blocked = 0",
      columns: (source) => ({
        insert: { read_at: source.createdAt + 5 },
        update: { read_at: source.createdAt + 7 },
      }),
    })
    await db.exec("ALTER TABLE sources ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0")
    await db.exec("ALTER TABLE sources ADD COLUMN read_at REAL NOT NULL DEFAULT 0")
    const store = db.store()
    await Effect.runPromise(
      store.putSource({
        id: "test:one",
        provider: "test",
        key: "one",
        url: "https://test.example",
        name: "One",
        image: null,
        links: [],
        items: [],
        feed: null,
        validators: {},
        refreshedAt: null,
        createdAt: 10,
      }),
    )
    expect(await db.one("SELECT read_at FROM sources")).toEqual({ read_at: 15 })
    const engine = createEngine({ store, plugins: [plugin, rss()], now: () => 10 })
    await Effect.runPromise(engine.open("test", "one"))
    expect(await db.one("SELECT read_at FROM sources")).toEqual({ read_at: 17 })
    await db.exec("UPDATE sources SET blocked = 1")
    expect(await Effect.runPromise(Effect.flip(store.getSource("test:one")))).toMatchObject({
      _tag: "NotFound",
    })
  })

  test(`${name} saves step results, replacing the ones computed again`, async () => {
    const store = (await create()).store()
    await Effect.runPromise(
      store.putResults(
        new Map([
          ["one@1/a", "first"],
          ["one@1/b", "second"],
        ]),
      ),
    )
    expect(
      Object.fromEntries(await Effect.runPromise(store.getResults(["one@1/a", "one@1/c"]))),
    ).toEqual({ "one@1/a": "first" })
    await Effect.runPromise(store.putResults(new Map([["one@1/a", "again"]])))
    expect(Object.fromEntries(await Effect.runPromise(store.getResults(["one@1/a"])))).toEqual({
      "one@1/a": "again",
    })
  })
}

test("postgresStore saves and reads step results past its chunk sizes", async () => {
  const store = (await postgres()).store()
  const entries = new Map(
    Array.from({ length: 1_001 }, (_, index) => [`one@1/${index}`, `value ${index}`] as const),
  )
  await Effect.runPromise(store.putResults(entries))
  const saved = await Effect.runPromise(store.getResults([...entries.keys(), "one@1/missing"]))
  expect(saved.size).toBe(1_001)
  expect(saved.get("one@1/1000")).toBe("value 1000")
  expect(saved.has("one@1/missing")).toBe(false)
})
