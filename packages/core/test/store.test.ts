import { Database } from "bun:sqlite"
import { PGlite } from "@electric-sql/pglite"
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { InvalidInput } from "../src/errors.ts"
import { rss } from "../src/formats.ts"
import { definePlugin } from "../src/plugin-core.ts"
import type { StoredSource } from "../src/schema.ts"
import {
  d1Store,
  durableObjectStore,
  kvStore,
  memoryStore,
  postgresSchema,
  postgresStore,
  schema,
  sqliteStore,
} from "../src/store-core.ts"
import type {
  D1Options,
  KvList,
  KvNamespace,
  PostgresClient,
  SqlCursor,
  SqlDatabase,
  SqlStatement,
  SqlStorage,
  SqlValue,
  Store,
} from "../src/store-core.ts"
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

/** PGlite, a Postgres engine in WebAssembly, with the same minimal client the drivers adapt to. */
function pglite(db: PGlite): PostgresClient {
  return async (query, values) => {
    const result = values === undefined ? await db.query(query) : await db.query(query, values)
    // SAFETY: PGlite returns one plain object per row, which postgresStore parses with a schema.
    return result.rows as object[]
  }
}

/** bun:sqlite behind Durable Object SQLite: several statements per exec, and cursors. */
function durableSqlite(): SqlStorage {
  const raw = new Database(":memory:")
  const exec = (query: string, ...bindings: SqlValue[]): SqlCursor => {
    // Durable Objects allow at most 100 bound parameters per query.
    if (bindings.length > 100) throw new Error(`Bound ${bindings.length} parameters`)
    const statements = query
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0)
    const last = statements.length - 1
    let rows: object[] = []
    statements.forEach((statement, index) => {
      const prepared = raw.prepare(statement)
      // Durable Objects only bind the last statement in a multi-statement query.
      const values = index === last ? bindings : []
      if (prepared.columnNames.length === 0) {
        prepared.run(...values)
        return
      }
      // SAFETY: bun:sqlite returns one plain object per row, which the store parses with a schema.
      rows = prepared.all(...values) as object[]
    })
    return {
      toArray: () => rows,
      one: () => {
        if (rows.length !== 1) throw new Error("Expected exactly one row")
        return rows[0] as object
      },
    }
  }
  return { exec }
}

/** Cloudflare KV in a Map: text and JSON reads, deletes, and prefix listings of a few keys a page. */
class FakeKv implements KvNamespace {
  readonly values = new Map<string, string>()

  get(key: string, type: "text"): Promise<string | null>
  get<Value = unknown>(key: string, type: "json"): Promise<Value | null>
  async get(key: string, type: "json" | "text"): Promise<unknown> {
    const value = this.values.get(key)
    if (value === undefined) return null
    return type === "json" ? (JSON.parse(value) as unknown) : value
  }

  async put(key: string, value: string): Promise<void> {
    this.values.set(key, value)
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key)
  }

  async list(
    options: { readonly prefix?: string; readonly cursor?: string } = {},
  ): Promise<KvList> {
    const names = [...this.values.keys()]
      .filter((name) => name.startsWith(options.prefix ?? ""))
      .sort()
    const start = options.cursor === undefined ? 0 : names.indexOf(options.cursor) + 1
    const keys = names.slice(start, start + 2).map((name) => ({ name }))
    const last = keys.at(-1)?.name
    return start + keys.length < names.length && last !== undefined
      ? { keys, list_complete: false, cursor: last }
      : { keys, list_complete: true }
  }
}

const plugin = (onFetch: () => void = () => {}) =>
  definePlugin({
    id: "test",
    providers: [
      {
        id: "test",
        matches: () => true,
        ref: () => "one",
        url: () => new URL("https://test.example/c/one"),
        resolve: () =>
          Effect.succeed({ key: "one", url: "https://test.example", name: "One", image: null }),
        fetch: () => {
          onFetch()
          return Effect.succeed({
            items: [item("a", 1, { language: "es" })],
            validators: { page: "v1" },
          })
        },
      },
    ],
  })

const stored = (): StoredSource => ({
  id: "test:one",
  provider: "test",
  key: "one",
  url: "https://test.example/c/one",
  name: "One",
  image: null,
  links: [],
  items: [item("a", 1)],
  feed: null,
  validators: { page: "v1" },
  refreshedAt: 1,
  createdAt: 1,
})

type Storage = () => { readonly store: () => Store } | Promise<{ readonly store: () => Store }>

/** The cases every store must pass, on whichever database backs it. */
function storeCases(label: string, storage: Storage) {
  test(`${label} keeps aliases, sources and step results`, async () => {
    const store = (await storage()).store()
    // Sources go in before their aliases, which Postgres checks with a foreign key.
    const source = stored()
    await Effect.runPromise(store.putSource(source))
    expect(await Effect.runPromise(store.getSource("test:one"))).toEqual(source)
    expect(await Effect.runPromise(store.getSource("test:missing"))).toBeUndefined()

    await Effect.runPromise(store.putAlias("test:one", "test:one"))
    expect(await Effect.runPromise(store.getAlias("test:one"))).toBe("test:one")
    expect(await Effect.runPromise(store.getAlias("test:missing"))).toBeUndefined()
  })

  test(`${label} keeps sources, aliases and validators`, async () => {
    const db = await storage()
    let fetches = 0
    const engine = createEngine({ store: db.store(), plugins: [plugin(() => fetches++), rss()] })
    const source = await Effect.runPromise(engine.open("test", "one"))
    expect(source).toMatchObject({ id: "test:one", name: "One", validators: { page: "v1" } })
    expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])

    // A second engine on the same database reads it back, alias and all, without fetching again.
    const again = createEngine({ store: db.store(), plugins: [plugin(() => fetches++), rss()] })
    const read = await Effect.runPromise(again.open("test", "one"))
    expect(read.items.map((entry) => entry.key)).toEqual(["a"])
    expect(fetches).toBe(1)
    // Saves and reads back the optional provider language with the items.
    expect(read.items[0]?.language).toBe("es")
  })

  test(`${label} saves and replaces step results`, async () => {
    const store = (await storage()).store()
    expect(await Effect.runPromise(store.getResults([]))).toEqual(new Map())
    await Effect.runPromise(store.putResults(new Map()))
    const entries = new Map([
      ["test@1/a", "one"],
      ["test@1/empty", ""],
      ["test@1/unicode", "café ☕"],
    ])
    await Effect.runPromise(store.putResults(entries))
    expect(
      await Effect.runPromise(
        store.getResults(["test@1/a", "test@1/empty", "test@1/unicode", "test@1/missing"]),
      ),
    ).toEqual(entries)
    await Effect.runPromise(store.putResults(new Map([["test@1/a", "two"]])))
    expect(await Effect.runPromise(store.getResults(["test@1/a"]))).toEqual(
      new Map([["test@1/a", "two"]]),
    )
  })

  test(`${label} chunks step results past the bound parameter limit`, async () => {
    const store = (await storage()).store()
    const entries = new Map(
      Array.from({ length: 65 }, (_, index) => [`test@1/${index}`, `value ${index}`]),
    )
    await Effect.runPromise(store.putResults(entries))
    // More keys than fit in one query, so both the write batches and the reads split.
    const missing = Array.from({ length: 95 }, (_, index) => `missing/${index}`)
    expect(await Effect.runPromise(store.getResults([...entries.keys(), ...missing]))).toEqual(
      entries,
    )
  })
}

storeCases("memoryStore", () => {
  const store = memoryStore()
  return { store: () => store }
})

storeCases("d1Store", () => {
  const raw = new Database(":memory:")
  raw.exec(schema)
  return { store: () => d1Store(d1(raw)) }
})

storeCases("sqliteStore", () => {
  const raw = new Database(":memory:")
  return { store: () => sqliteStore(raw) }
})

storeCases("durableObjectStore", () => {
  const db = durableSqlite()
  db.exec(schema)
  return { store: () => durableObjectStore(db) }
})

storeCases("kvStore", () => {
  const namespace = new FakeKv()
  return { store: () => kvStore(namespace) }
})

storeCases("postgresStore", async () => {
  const db = new PGlite()
  await db.exec(postgresSchema)
  return { store: () => postgresStore(pglite(db)) }
})

interface OptionsDatabase {
  store(options?: D1Options): Store
  exec(sql: string): Promise<void>
  one(sql: string): Promise<object | undefined>
}

/** Stores that take options. `d1Store` and `postgresStore` need their schema; `sqliteStore` creates its own. */
const stores: readonly {
  readonly name: string
  readonly create: () => Promise<OptionsDatabase>
}[] = [
  {
    name: "d1Store",
    create: async () => {
      const raw = new Database(":memory:")
      raw.exec(schema)
      return {
        store: (options) => d1Store(d1(raw), options),
        exec: async (sql) => {
          raw.exec(sql)
        },
        one: async (sql) => raw.query(sql).get() as object | undefined,
      }
    },
  },
  {
    name: "sqliteStore",
    create: async () => {
      const raw = new Database(":memory:")
      sqliteStore(raw)
      return {
        store: (options) => sqliteStore(raw, options),
        exec: async (sql) => {
          raw.exec(sql)
        },
        one: async (sql) => raw.query(sql).get() as object | undefined,
      }
    },
  },
  {
    name: "postgresStore",
    create: async () => {
      const db = new PGlite()
      await db.exec(postgresSchema)
      return {
        store: (options) => postgresStore(pglite(db), options),
        exec: (sql) => db.exec(sql).then(() => undefined),
        one: async (sql) => (await db.query(sql)).rows[0] as object | undefined,
      }
    },
  },
]

for (const { name, create } of stores) {
  test(`${name} saves extra columns and hides rows that aren't available`, async () => {
    const db = await create()
    await db.exec("ALTER TABLE sources ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0")
    await db.exec("ALTER TABLE sources ADD COLUMN read_at REAL NOT NULL DEFAULT 0")
    const store = db.store({
      available: "blocked = 0",
      columns: (source) => ({
        insert: { read_at: source.createdAt + 5 },
        update: { read_at: source.createdAt + 7 },
      }),
    })
    await Effect.runPromise(store.putSource({ ...stored(), refreshedAt: null, createdAt: 10 }))
    expect(await db.one("SELECT read_at FROM sources")).toEqual({ read_at: 15 })
    const engine = createEngine({ store, plugins: [plugin(), rss()], now: () => 10 })
    await Effect.runPromise(engine.open("test", "one"))
    expect(await db.one("SELECT read_at FROM sources")).toEqual({ read_at: 17 })
    await db.exec("UPDATE sources SET blocked = 1")
    expect(await Effect.runPromise(Effect.flip(store.getSource("test:one")))).toMatchObject({
      _tag: "NotFound",
    })
  })
}

test("sqliteStore creates the schema and takes prepare-only databases", async () => {
  const raw = new Database(":memory:")
  // A database with prepare only, without bun:sqlite's query or the exec to run the schema in one.
  const db = { prepare: (sql: string) => raw.prepare(sql) }
  const engine = createEngine({ store: sqliteStore(db), plugins: [plugin(), rss()] })
  await Effect.runPromise(engine.open("test", "one"))
  expect(raw.query("SELECT count(*) AS count FROM sources").get()).toEqual({ count: 1 })
  expect(raw.query("SELECT alias FROM aliases").all()).toEqual([{ alias: "test:one" }])
  expect(raw.query("SELECT count(*) AS count FROM results").get()).toEqual({ count: 0 })
})

test("sqliteStore reads databases that return integers as bigint", async () => {
  // bun:sqlite and better-sqlite3 do this with safe integers on, and D1 never does.
  const raw = new Database(":memory:", { safeIntegers: true })
  const engine = createEngine({ store: sqliteStore(raw), plugins: [plugin(), rss()] })
  await Effect.runPromise(engine.open("test", "one"))
  const source = await Effect.runPromise(sqliteStore(raw).getSource("test:one"))
  expect(source).toMatchObject({ id: "test:one", name: "One" })
  expect(source?.feed?.map((entry) => entry.key)).toEqual(["a"])
})

test("sqliteStore saves step results in one transaction", async () => {
  const raw = new Database(":memory:")
  let inserts = 0
  // The third chunk of results fails, after two have run.
  const db = {
    prepare: (sql: string) => {
      if (sql.startsWith("INSERT OR REPLACE INTO results") && ++inserts === 3)
        throw new Error("disk full")
      return raw.prepare(sql)
    },
  }
  const store = sqliteStore(db)
  const entries = new Map(
    Array.from({ length: 65 }, (_, index) => [`test@1/${index}`, `value ${index}`]),
  )
  expect(await Effect.runPromise(Effect.flip(store.putResults(entries)))).toMatchObject({
    _tag: "StorageError",
  })
  expect(raw.query("SELECT count(*) AS count FROM results").get()).toEqual({ count: 0 })
  await Effect.runPromise(store.putResults(entries))
  expect(raw.query("SELECT count(*) AS count FROM results").get()).toEqual({ count: 65 })
})

test("sqliteStore needs a database with prepare or query", () => {
  expect(() => sqliteStore({})).toThrow(InvalidInput)
})

test("kvStore keeps each kind of key to itself", async () => {
  const namespace = new FakeKv()
  const store = kvStore(namespace)
  await Effect.runPromise(store.putAlias("test:one", "test:one"))
  await Effect.runPromise(store.putSource(stored()))
  await Effect.runPromise(
    store.putResults(
      new Map([
        ["test:one", "v"],
        ["a", "1"],
        ["b", "2"],
      ]),
    ),
  )
  // A host can list one kind at a time, and other keys in the namespace stay out of it.
  const listAll = async (prefix: string) => {
    const names: string[] = []
    let cursor: string | undefined
    do {
      const page = await namespace.list(cursor === undefined ? { prefix } : { prefix, cursor })
      names.push(...page.keys.map((key) => key.name))
      cursor = page.list_complete ? undefined : page.cursor
    } while (cursor !== undefined)
    return names
  }
  namespace.values.set("elsewhere", "x")
  expect(await listAll("alias/")).toEqual(["alias/test:one"])
  expect(await listAll("result/")).toEqual(["result/a", "result/b", "result/test:one"])
  expect(await listAll("source/")).toEqual(["source/test:one"])
  // A result key named like the source leaves the source and its alias intact.
  expect(await Effect.runPromise(store.getAlias("test:one"))).toBe("test:one")
  expect(await Effect.runPromise(store.getSource("test:one"))).toEqual(stored())
  expect(await Effect.runPromise(store.getResults(["test:one"]))).toEqual(
    new Map([["test:one", "v"]]),
  )
})

test("postgresStore saves and reads step results past its chunk sizes", async () => {
  const db = new PGlite()
  await db.exec(postgresSchema)
  const store = postgresStore(pglite(db))
  const entries = new Map(
    Array.from({ length: 1_001 }, (_, index) => [`one@1/${index}`, `value ${index}`] as const),
  )
  await Effect.runPromise(store.putResults(entries))
  const saved = await Effect.runPromise(store.getResults([...entries.keys(), "one@1/missing"]))
  expect(saved.size).toBe(1_001)
  expect(saved.get("one@1/1000")).toBe("value 1000")
  expect(saved.has("one@1/missing")).toBe(false)
})
