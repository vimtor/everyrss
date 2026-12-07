import { Clock, Effect } from "effect"
import { NotFound, StorageError } from "./errors.ts"
import type { StoredSource } from "./schema.ts"
import type { Store } from "./store-core.ts"
import {
  chunks,
  decodeAliases,
  decodeResults,
  decodeRow,
  selectAlias,
  selectResults,
  selectSource,
  sourceUpsert,
  upsertAlias,
  upsertResults,
} from "./sqlite.ts"
import type { SqlValue } from "./sqlite.ts"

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
  const run = <A>(what: string, query: () => A) =>
    Effect.try({
      try: query,
      catch: () => new StorageError({ message: `Could not ${what}` }),
    })
  const corrupt = (what: string) => () => new StorageError({ message: `Stored ${what} is invalid` })

  return {
    getAlias: (alias) =>
      run("read an alias", () => sql.exec(selectAlias, alias).toArray()).pipe(
        Effect.flatMap(decodeAliases),
        Effect.mapError((error) => (error._tag === "StorageError" ? error : corrupt("alias")())),
        Effect.map((rows) => rows[0]?.source_id),
      ),
    putAlias: (alias, id) =>
      run("save an alias", () => sql.exec(upsertAlias, alias, id)).pipe(Effect.asVoid),
    getSource: Effect.fn("durableObject.getSource")(function* (id) {
      // One Durable Object per instance, so every row is available.
      const rows = yield* run("read a source", () => sql.exec(selectSource("1"), id).toArray())
      if (rows.length === 0) return undefined
      const row = yield* decodeRow(rows[0]).pipe(Effect.mapError(corrupt("source")))
      if (!row.available)
        return yield* new NotFound({ message: "This feed is no longer available" })
      const source: StoredSource = {
        id: row.id,
        provider: row.provider,
        key: row.key,
        url: row.url,
        name: row.name,
        image: row.image,
        links: row.links,
        items: row.items,
        feed: row.feed,
        validators: row.validators,
        refreshedAt: row.refreshed_at,
        createdAt: row.created_at,
      }
      return source
    }),
    putSource: (value) => {
      const { query, values } = sourceUpsert(value)
      return run("save a source", () => sql.exec(query, ...values)).pipe(Effect.asVoid)
    },
    getResults: (keys) =>
      Effect.forEach(chunks(keys, 90), (chunk) =>
        run("read step results", () =>
          sql.exec(selectResults(chunk.length), ...chunk).toArray(),
        ).pipe(
          Effect.flatMap((rows) => decodeResults(rows).pipe(Effect.mapError(corrupt("results")))),
        ),
      ).pipe(Effect.map((pages) => new Map(pages.flat().map((row) => [row.key, row.value])))),
    putResults: Effect.fn("durableObject.putResults")(function* (entries) {
      if (entries.size === 0) return
      const now = yield* Clock.currentTimeMillis
      // Durable Objects cap bound parameters near 100, so three per row leaves chunks of 30.
      yield* Effect.forEach(chunks([...entries], 30), (chunk) =>
        run("save step results", () =>
          sql.exec(
            upsertResults(chunk.length),
            ...chunk.flatMap(([key, value]) => [key, value, now]),
          ),
        ),
      ).pipe(Effect.asVoid)
    }),
  }
}
