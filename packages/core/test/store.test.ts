import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { d1Store, schema } from "../src/store-core.ts"
import type { SqlDatabase, SqlStatement, SqlValue } from "../src/store-core.ts"
import { item } from "./fixtures.ts"
import { definePlugin } from "../src/plugin-core.ts"

/** bun:sqlite behind D1's interface, the way someone would self-host without Cloudflare. */
function sqlite(): SqlDatabase & { raw: Database } {
  const raw = new Database(":memory:")
  raw.exec(schema)
  const statement = (sql: string, values: SqlValue[] = []): SqlStatement => ({
    bind: (...next) => statement(sql, next),
    // SAFETY: bun:sqlite returns one plain object per row, which d1Store parses with a schema.
    all: async () => ({ results: raw.query(sql).all(...values) as object[] }),
    run: async () => raw.query(sql).run(...values),
  })
  return {
    raw,
    prepare: (sql) => statement(sql),
    batch: async (statements) => Promise.all(statements.map((entry) => entry.run())),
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
      fetch: () =>
        Effect.succeed({
          items: [item("a", 1, { language: "es" })],
          validators: { page: "v1" },
        }),
    },
  ],
})

test("d1Store keeps sources, aliases and validators in SQLite", async () => {
  const db = sqlite()
  const engine = createEngine({ store: d1Store(db), plugins: [plugin, rss()] })
  await Effect.runPromise(engine.open("test", "one"))
  // A second engine on the same database reads it back without fetching again.
  const again = createEngine({ store: d1Store(db), plugins: [plugin, rss()] })
  const source = await Effect.runPromise(again.open("test", "one"))
  expect(source).toMatchObject({ id: "test:one", name: "One", validators: { page: "v1" } })
  expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])
  // Saves and reads back the optional provider language with the items.
  expect(source.items[0]?.language).toBe("es")
})

test("d1Store saves extra columns and hides rows that aren't available", async () => {
  const db = sqlite()
  db.raw.exec("ALTER TABLE sources ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0")
  db.raw.exec("ALTER TABLE sources ADD COLUMN read_at REAL NOT NULL DEFAULT 0")
  const store = d1Store(db, {
    available: "blocked = 0",
    columns: (source) => ({ insert: { read_at: source.createdAt + 5 } }),
  })
  const engine = createEngine({ store, plugins: [plugin, rss()], now: () => 10 })
  await Effect.runPromise(engine.open("test", "one"))
  expect(db.raw.query("SELECT read_at FROM sources").get()).toEqual({ read_at: 15 })
  db.raw.exec("UPDATE sources SET blocked = 1")
  expect(await Effect.runPromise(Effect.flip(store.getSource("test:one")))).toMatchObject({
    _tag: "NotFound",
  })
})
