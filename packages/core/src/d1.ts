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
  upsertResult,
} from "./sqlite.ts"
import type { SourceColumns, SqlValue } from "./sqlite.ts"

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

export interface D1Options {
  /** Extra columns saved with each source, such as a refresh schedule. `insert` only applies to new rows. */
  readonly columns?: (source: StoredSource) => SourceColumns
  /** A SQL condition for rows still available. Others read as not found, such as feeds taken down. */
  readonly available?: string
}

/** The engine's store on SQLite through D1's interface. Create the tables with `schema`. */
export function d1Store(db: SqlDatabase, options: D1Options = {}): Store {
  const run = <A>(what: string, query: () => Promise<A>) =>
    Effect.tryPromise({
      try: query,
      catch: () => new StorageError({ message: `Could not ${what}` }),
    })
  const corrupt = (what: string) => () => new StorageError({ message: `Stored ${what} is invalid` })
  const available = options.available ?? "1"

  return {
    getAlias: (alias) =>
      run("read an alias", () => db.prepare(selectAlias).bind(alias).all()).pipe(
        Effect.flatMap((page) => decodeAliases(page.results)),
        Effect.mapError((error) => (error._tag === "StorageError" ? error : corrupt("alias")())),
        Effect.map((rows) => rows[0]?.source_id),
      ),
    putAlias: (alias, id) =>
      run("save an alias", () => db.prepare(upsertAlias).bind(alias, id).run()).pipe(Effect.asVoid),
    getSource: Effect.fn("d1.getSource")(function* (id) {
      const page = yield* run("read a source", () =>
        db.prepare(selectSource(available)).bind(id).all(),
      )
      if (page.results.length === 0) return undefined
      const row = yield* decodeRow(page.results[0]).pipe(Effect.mapError(corrupt("source")))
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
      const { query, values } = sourceUpsert(value, options.columns?.(value))
      return run("save a source", () =>
        db
          .prepare(query)
          .bind(...values)
          .run(),
      ).pipe(Effect.asVoid)
    },
    getResults: (keys) =>
      Effect.forEach(chunks(keys, 90), (chunk) =>
        run("read step results", () =>
          db
            .prepare(selectResults(chunk.length))
            .bind(...chunk)
            .all(),
        ).pipe(
          Effect.flatMap((page) =>
            decodeResults(page.results).pipe(Effect.mapError(corrupt("results"))),
          ),
        ),
      ).pipe(Effect.map((pages) => new Map(pages.flat().map((row) => [row.key, row.value])))),
    putResults: Effect.fn("d1.putResults")(function* (entries) {
      if (entries.size === 0) return
      const now = yield* Clock.currentTimeMillis
      const insert = db.prepare(upsertResult)
      yield* run("save step results", () =>
        db.batch([...entries].map(([key, value]) => insert.bind(key, value, now))),
      )
    }),
  }
}
