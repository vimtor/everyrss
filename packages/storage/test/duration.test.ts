import { Database } from "bun:sqlite"
import type { SQLQueryBindings } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types"
import { Storage } from "@feedbrew/core"
import type { Item, Source } from "@feedbrew/core"
import { cloudflareD1 } from "../src/cloudflare-d1.ts"
import { memory } from "../src/memory.ts"

const migrations = await Promise.all(
  ["0001_schema.sql", "0002_remove_read_tokens.sql", "0003_item_duration.sql"].map((name) =>
    Bun.file(new URL(`../migrations/${name}`, import.meta.url)).text(),
  ),
)

function d1(database: Database) {
  const bindings = Schema.Array(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite])))
  class Statement implements D1PreparedStatement {
    constructor(
      readonly sql: string,
      readonly values: SQLQueryBindings[] = [],
    ) {}
    bind(...values: unknown[]) {
      return new Statement(this.sql, [...Schema.decodeUnknownSync(bindings)(values)])
    }
    execute<T>(): D1Result<T> {
      const results = database.query<T, SQLQueryBindings[]>(this.sql).all(...this.values)
      const changes = database
        .query<{ count: number }, []>("SELECT changes() AS count")
        .get()!.count
      return {
        success: true,
        results,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: results.length,
          rows_written: changes,
          last_row_id: 0,
          changed_db: changes > 0,
          changes,
        },
      }
    }
    all<T>() {
      return Promise.resolve(this.execute<T>())
    }
    run<T>() {
      return Promise.resolve(this.execute<T>())
    }
    first<T>(column?: string): Promise<T | null> {
      if (column !== undefined)
        return Promise.resolve(
          database.query<Record<string, T>, SQLQueryBindings[]>(this.sql).get(...this.values)?.[
            column
          ] ?? null,
        )
      return Promise.resolve(database.query<T, SQLQueryBindings[]>(this.sql).get(...this.values))
    }
    raw(): never {
      throw new Error("Unexpected raw query")
    }
  }
  const binding: D1Database = {
    prepare: (sql) => new Statement(sql),
    batch: <T>(statements: D1PreparedStatement[]) =>
      Promise.resolve(
        database.transaction(() =>
          statements.map((statement) => {
            if (!(statement instanceof Statement)) throw new Error("Unexpected statement")
            return statement.execute<T>()
          }),
        )(),
      ),
    exec: () => {
      throw new Error("Unexpected exec")
    },
    dump: () => {
      throw new Error("Unexpected dump")
    },
    withSession: () => {
      throw new Error("Unexpected session")
    },
  }
  return cloudflareD1(binding)
}

test.each(["memory", "d1"])(
  "%s persists nullable duration and preserves item IDs on updates",
  async (backend) => {
    using database = new Database(":memory:")
    for (const migration of migrations) database.exec(migration)
    const source: Source = {
      id: "source",
      provider: "youtube",
      upstreamKey: "channel",
      url: "https://example.com",
      name: "Example",
      createdAt: 1,
      updatedAt: 1,
    }
    const item: Item = {
      id: "original",
      sourceId: source.id,
      upstreamKey: "video",
      title: "Video",
      description: "",
      author: "Example",
      url: "https://example.com/video",
      publishedAt: 1,
      updatedAt: 1,
      metadata: {},
    }
    await Effect.runPromise(
      Effect.gen(function* () {
        const storage = yield* Storage
        yield* storage.createSource(source)
        yield* storage.writeItems(source.id, [item])
        expect((yield* storage.readItems(source.id))[0]?.duration).toBeNull()
        yield* storage.writeItems(source.id, [
          { ...item, id: "candidate", updatedAt: 2, duration: 123_000 },
        ])
        expect((yield* storage.readItems(source.id))[0]).toMatchObject({
          id: "original",
          duration: 123_000,
        })
        yield* storage.writeItems(source.id, [{ ...item, duration: 10 }])
        expect((yield* storage.readItems(source.id))[0]?.duration).toBe(123_000)
        yield* storage.writeItems(source.id, [{ ...item, updatedAt: 3, duration: 0 }])
        expect((yield* storage.readItems(source.id))[0]?.duration).toBe(0)
        yield* storage.writeItems(source.id, [{ ...item, updatedAt: 4, duration: null }])
        expect((yield* storage.readItems(source.id))[0]).toMatchObject({
          id: "original",
          duration: null,
        })
        const other = { ...source, id: "other", upstreamKey: "other-channel" }
        yield* storage.createSource(other)
        yield* storage.writeItems(other.id, [{ ...item, id: "other-item", sourceId: other.id }])
        yield* storage.writeItems(
          source.id,
          [{ ...item, id: "new", upstreamKey: "new-video" }],
          ["video"],
        )
        expect((yield* storage.readItems(source.id)).map((item) => item.id)).toEqual(["new"])
        expect((yield* storage.readItems(other.id)).map((item) => item.id)).toEqual(["other-item"])
        yield* storage.writeItems(source.id, [], ["new-video"])
        expect(yield* storage.readItems(source.id)).toEqual([])
      }).pipe(Effect.provide(backend === "memory" ? memory() : d1(database))),
    )
  },
)
