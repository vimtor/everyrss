import { Effect } from "effect"
import type { Store } from "./store-core.ts"
import { sqlStore } from "./sql.ts"
import type { SqlValue } from "./sql.ts"

/** A cursor from Durable Object SQLite, as `exec()` returns it. Consume it before awaiting. */
export interface SqlCursor {
  toArray(): readonly object[]
  one(): object
}

/** Durable Object SQLite storage, shaped like Cloudflare's `SqlStorage`, so it needs no import. */
export interface SqlStorage {
  exec(query: string, ...bindings: SqlValue[]): SqlCursor
}

/** The engine's store on a Durable Object's SQLite storage. Create the tables with `schema`. */
export function durableObjectStore(sql: SqlStorage): Store {
  // One Durable Object per instance, so every row is available.
  return sqlStore("durableObject", {
    all: ({ query, values }) => Effect.try(() => sql.exec(query, ...values).toArray()),
    run: ({ query, values }) => Effect.try(() => sql.exec(query, ...values)),
    // Writes with no await between them commit together in a Durable Object.
    batch: (statements) =>
      Effect.try(() => {
        for (const { query, values } of statements) sql.exec(query, ...values)
      }),
  })
}
