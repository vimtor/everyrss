import { Effect } from "effect"
import type { Store } from "./store-core.ts"
import { sqlStore } from "./sql.ts"
import type { SqlQuery, SqlStoreOptions, SqlValue } from "./sql.ts"

/** A prepared statement, shaped like Cloudflare D1's, so D1 works without importing it. */
export interface SqlStatement {
  bind(...values: SqlValue[]): SqlStatement
  all(): Promise<{ readonly results: readonly object[] }>
  run(): Promise<object>
}

/** A SQLite database with D1's interface: Cloudflare D1, or an adapter over bun:sqlite or libSQL. */
export interface SqlDatabase {
  prepare(query: string): SqlStatement
  batch(statements: SqlStatement[]): Promise<readonly object[]>
}

export type D1Options = SqlStoreOptions

/** The engine's store on SQLite through D1's interface. Create the tables with `schema`. */
export function d1Store(db: SqlDatabase, options: D1Options = {}): Store {
  const prepare = ({ query, values }: SqlQuery) => db.prepare(query).bind(...values)
  return sqlStore(
    "d1",
    {
      all: (statement) =>
        Effect.tryPromise(() => prepare(statement).all()).pipe(Effect.map((page) => page.results)),
      run: (statement) => Effect.tryPromise(() => prepare(statement).run()),
      batch: (statements) => Effect.tryPromise(() => db.batch(statements.map(prepare))),
    },
    options,
  )
}
