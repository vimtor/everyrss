import { d1Store, schema } from "./d1.ts"
import type { D1Options, SqlDatabase, SqlStatement, SqlValue } from "./d1.ts"
import { InvalidInput, StorageError } from "./errors.ts"
import type { Store } from "./store-core.ts"

/** A statement from bun:sqlite or better-sqlite3. */
export interface SqliteStatement {
  all(...values: SqlValue[]): readonly unknown[]
  run(...values: SqlValue[]): object
}

/** A SQLite database with bun:sqlite's or better-sqlite3's interface. */
export interface SqliteDatabase {
  prepare?(query: string): SqliteStatement
  query?(query: string): SqliteStatement
  exec?(query: string): unknown
}

/** The same options as `d1Store`: extra columns saved with each source, and an availability condition. */
export type SqliteOptions = D1Options

type Query = (sql: string) => SqliteStatement

function createSchema(db: SqliteDatabase, query: Query) {
  try {
    if (db.exec !== undefined) {
      db.exec(schema)
      return
    }
    // Without exec, the schema is still plain SQLite: one statement per semicolon.
    for (const part of schema.split(";")) {
      const sql = part.trim()
      if (sql !== "") query(sql).run()
    }
  } catch {
    throw new StorageError({ message: "Could not create the store's tables" })
  }
}

/** bun:sqlite and better-sqlite3 run synchronously; D1's interface promises. */
function adapter(query: Query): SqlDatabase {
  const statement = (sql: string, values: readonly SqlValue[] = []): SqlStatement => ({
    bind: (...next) => statement(sql, next),
    all: () =>
      Promise.resolve({
        // SAFETY: SQLite returns one plain object per row, which d1Store parses with a schema.
        results: query(sql).all(...values) as readonly object[],
      }),
    run: () => Promise.resolve(query(sql).run(...values)),
  })
  return {
    prepare: (sql) => statement(sql),
    batch: (statements) => Promise.all(statements.map((entry) => entry.run())),
  }
}

/**
 * The engine's store on SQLite, for self-hosting without Cloudflare: pass a bun:sqlite or
 * better-sqlite3 database and it creates its tables if they're missing.
 */
export function sqliteStore(db: SqliteDatabase, options: SqliteOptions = {}): Store {
  const query = db.query?.bind(db) ?? db.prepare?.bind(db)
  if (query === undefined)
    throw new InvalidInput({ message: "The database needs prepare or query" })
  createSchema(db, query)
  return d1Store(adapter(query), options)
}
