import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { InvalidInput } from "../src/errors.ts"
import { rss } from "../src/formats.ts"
import { definePlugin } from "../src/plugin-core.ts"
import { d1Store, schema, sqliteStore } from "../src/store-core.ts"
import type { D1Options, Store, SqlDatabase, SqlStatement, SqlValue } from "../src/store-core.ts"
import { item } from "./fixtures.ts"

/** bun:sqlite behind D1's interface, the way someone would self-host with `d1Store`. */
function d1(raw: Database): SqlDatabase {
  const statement = (sql: string, values: SqlValue[] = []): SqlStatement => ({
    bind: (...next) => statement(sql, next),
    // SAFETY: bun:sqlite returns one plain object per row, which d1Store parses with a schema.
    all: async () => ({ results: raw.query(sql).all(...values) as object[] }),
    run: async () => raw.query(sql).run(...values),
  })
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => Promise.all(statements.map((entry) => entry.run())),
  }
}

/** Each store, on one database. `d1Store` needs `schema`; `sqliteStore` creates its own tables. */
const stores = [
  {
    name: "d1Store",
    store: (raw: Database, options?: D1Options): Store => {
      raw.exec(schema)
      return d1Store(d1(raw), options)
    },
  },
  {
    name: "sqliteStore",
    store: (raw: Database, options?: D1Options): Store => sqliteStore(raw, options),
  },
]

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

for (const { name, store } of stores) {
  test(`${name} keeps sources, aliases and validators in SQLite`, async () => {
    const raw = new Database(":memory:")
    const engine = createEngine({ store: store(raw), plugins: [plugin, rss()] })
    await Effect.runPromise(engine.open("test", "one"))
    // A second engine on the same database reads it back without fetching again.
    const again = createEngine({ store: store(raw), plugins: [plugin, rss()] })
    const source = await Effect.runPromise(again.open("test", "one"))
    expect(source).toMatchObject({ id: "test:one", name: "One", validators: { page: "v1" } })
    expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])
  })

  test(`${name} saves extra columns and hides rows that aren't available`, async () => {
    const raw = new Database(":memory:")
    store(raw)
    raw.exec("ALTER TABLE sources ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0")
    raw.exec("ALTER TABLE sources ADD COLUMN read_at REAL NOT NULL DEFAULT 0")
    const configured = store(raw, {
      available: "blocked = 0",
      columns: (source) => ({ insert: { read_at: source.createdAt + 5 } }),
    })
    const engine = createEngine({ store: configured, plugins: [plugin, rss()], now: () => 10 })
    await Effect.runPromise(engine.open("test", "one"))
    expect(raw.query("SELECT read_at FROM sources").get()).toEqual({ read_at: 15 })
    raw.exec("UPDATE sources SET blocked = 1")
    expect(await Effect.runPromise(Effect.flip(configured.getSource("test:one")))).toMatchObject({
      _tag: "NotFound",
    })
  })
}

test("sqliteStore creates the schema and takes prepare-only databases", async () => {
  const raw = new Database(":memory:")
  // A database with prepare only, without bun:sqlite's query or the exec to run the schema in one.
  const db = { prepare: (sql: string) => raw.prepare(sql) }
  const engine = createEngine({ store: sqliteStore(db), plugins: [plugin, rss()] })
  await Effect.runPromise(engine.open("test", "one"))
  expect(raw.query("SELECT count(*) AS count FROM sources").get()).toEqual({ count: 1 })
  expect(raw.query("SELECT alias FROM aliases").all()).toEqual([{ alias: "test:one" }])
  expect(raw.query("SELECT count(*) AS count FROM results").get()).toEqual({ count: 0 })
})

test("sqliteStore reads databases that return integers as bigint", async () => {
  // bun:sqlite and better-sqlite3 do this with safe integers on, and D1 never does.
  const raw = new Database(":memory:", { safeIntegers: true })
  const engine = createEngine({ store: sqliteStore(raw), plugins: [plugin, rss()] })
  await Effect.runPromise(engine.open("test", "one"))
  const source = await Effect.runPromise(sqliteStore(raw).getSource("test:one"))
  expect(source).toMatchObject({ id: "test:one", name: "One" })
  expect(source?.feed?.map((entry) => entry.key)).toEqual(["a"])
})

test("sqliteStore needs a database with prepare or query", () => {
  expect(() => sqliteStore({})).toThrow(InvalidInput)
})
