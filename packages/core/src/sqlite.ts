import { Effect } from "effect"
import { InvalidInput, StorageError } from "./errors.ts"
import { schema, sqlStore } from "./sql.ts"
import type { SqlStoreOptions, SqlValue } from "./sql.ts"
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
export type SqliteOptions = SqlStoreOptions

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

/** Rows as plain objects, with SQLite's bigint integers as numbers. */
function rows(values: readonly unknown[]): readonly unknown[] {
  return values.map((value) =>
    Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, field]) => [
        key,
        typeof field === "bigint" ? Number(field) : field,
      ]),
    ),
  )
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
  return sqlStore(
    "sqlite",
    {
      all: (statement) => Effect.try(() => rows(query(statement.query).all(...statement.values))),
      run: (statement) => Effect.try(() => query(statement.query).run(...statement.values)),
      batch: (statements) =>
        Effect.try(() => {
          query("BEGIN").run()
          try {
            for (const statement of statements) query(statement.query).run(...statement.values)
            query("COMMIT").run()
          } catch (error) {
            query("ROLLBACK").run()
            throw error
          }
        }),
    },
    options,
  )
}
