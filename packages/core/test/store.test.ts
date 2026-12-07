import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { d1Store, kvStore, memoryStore, schema } from "../src/store-core.ts"
import type { StoredSource } from "../src/schema.ts"
import type {
  KvList,
  KvNamespace,
  SqlDatabase,
  SqlStatement,
  SqlValue,
  Store,
} from "../src/store-core.ts"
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

const stores: readonly [string, () => Store][] = [
  ["memoryStore", () => memoryStore()],
  ["d1Store", () => d1Store(sqlite())],
  ["kvStore", () => kvStore(new FakeKv())],
]

for (const [name, create] of stores) {
  test(`${name} keeps aliases, sources and step results`, async () => {
    const store = create()
    await Effect.runPromise(store.putAlias("test:one", "test:one"))
    expect(await Effect.runPromise(store.getAlias("test:one"))).toBe("test:one")
    expect(await Effect.runPromise(store.getAlias("test:missing"))).toBeUndefined()

    const source = stored()
    await Effect.runPromise(store.putSource(source))
    expect(await Effect.runPromise(store.getSource("test:one"))).toEqual(source)
    expect(await Effect.runPromise(store.getSource("test:missing"))).toBeUndefined()

    await Effect.runPromise(
      store.putResults(
        new Map([
          ["a", "1"],
          ["b", "2"],
        ]),
      ),
    )
    expect(await Effect.runPromise(store.getResults(["a", "missing"]))).toEqual(
      new Map([["a", "1"]]),
    )
  })

  test(`${name} keeps sources, aliases and validators between engines`, async () => {
    const store = create()
    const engine = createEngine({ store, plugins: [plugin, rss()] })
    await Effect.runPromise(engine.open("test", "one"))
    // A second engine on the same store reads it back without fetching again.
    const again = createEngine({ store, plugins: [plugin, rss()] })
    const source = await Effect.runPromise(again.open("test", "one"))
    expect(source).toMatchObject({ id: "test:one", name: "One", validators: { page: "v1" } })
    expect(source.feed?.map((entry) => entry.key)).toEqual(["a"])
  })
}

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
