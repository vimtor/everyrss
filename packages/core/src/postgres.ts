import { Clock, Effect, Schema } from "effect"
import { InvalidInput, NotFound, StorageError } from "./errors.ts"
import { Item } from "./schema.ts"
import type { StoredSource } from "./schema.ts"
import type { Store } from "./store-core.ts"

export type PostgresValue = string | number | boolean | null

/**
 * Runs one parameterized query and returns its rows: a thin adapter over postgres.js, pg or Neon.
 * The store sends `$1`-style placeholders and expects rows as plain objects.
 */
export type PostgresClient = (query: string, values?: PostgresValue[]) => Promise<readonly object[]>

export interface PostgresOptions {
  /** Extra columns saved with each source, such as a refresh schedule. `insert` only applies to new rows. */
  readonly columns?: (source: StoredSource) => {
    readonly insert?: Readonly<Record<string, PostgresValue>>
    readonly update?: Readonly<Record<string, PostgresValue>>
  }
  /** A SQL condition for rows still available. Others read as not found, such as feeds taken down. */
  readonly available?: string
}

/**
 * The tables `postgresStore` uses. Run it once without parameters, or copy it into your migrations
 * and add your own columns.
 */
export const postgresSchema = `CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  key TEXT NOT NULL,
  url TEXT NOT NULL,
  name TEXT NOT NULL,
  image TEXT,
  links JSONB NOT NULL DEFAULT '[]',
  items JSONB NOT NULL,
  feed JSONB,
  validators JSONB NOT NULL DEFAULT '{}',
  refreshed_at DOUBLE PRECISION,
  created_at DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS aliases (
  alias TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS aliases_source ON aliases(source_id);
CREATE TABLE IF NOT EXISTS results (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  created_at DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS results_age ON results(created_at);
`

const Row = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  key: Schema.String,
  url: Schema.String,
  name: Schema.String,
  image: Schema.NullOr(Schema.String),
  links: Schema.Array(Schema.String),
  items: Schema.Array(Item),
  feed: Schema.NullOr(Schema.Array(Item)),
  validators: Schema.Record(Schema.String, Schema.String),
  refreshed_at: Schema.NullOr(Schema.Finite),
  created_at: Schema.Finite,
  available: Schema.Boolean,
})
const decodeRow = Schema.decodeUnknownEffect(Row)
const Results = Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String }))
const decodeResults = Schema.decodeUnknownEffect(Results)
const AliasRows = Schema.Array(Schema.Struct({ source_id: Schema.String }))
const decodeAliases = Schema.decodeUnknownEffect(AliasRows)

const chunks = <A>(values: readonly A[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  )
const column = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name))
    throw new InvalidInput({ message: `Not a column name: ${name}` })
  return name
}
const json = (value: unknown) => JSON.stringify(value)

/** The engine's store on Postgres. Create the tables with `postgresSchema`. */
export function postgresStore(query: PostgresClient, options: PostgresOptions = {}): Store {
  const run = <A>(what: string, execute: () => Promise<A>) =>
    Effect.tryPromise({
      try: execute,
      catch: () => new StorageError({ message: `Could not ${what}` }),
    })
  const corrupt = (what: string) => () => new StorageError({ message: `Stored ${what} is invalid` })
  const available = options.available ?? "true"

  return {
    getAlias: (alias) =>
      run("read an alias", () =>
        query("SELECT source_id FROM aliases WHERE alias = $1", [alias]),
      ).pipe(
        Effect.flatMap((rows) => decodeAliases(rows)),
        Effect.mapError((error) => (error._tag === "StorageError" ? error : corrupt("alias")())),
        Effect.map((rows) => rows[0]?.source_id),
      ),
    putAlias: (alias, id) =>
      run("save an alias", () =>
        query(
          `INSERT INTO aliases (alias, source_id) VALUES ($1, $2)
          ON CONFLICT (alias) DO UPDATE SET source_id = EXCLUDED.source_id`,
          [alias, id],
        ),
      ).pipe(Effect.asVoid),
    getSource: Effect.fn("postgres.getSource")(function* (id) {
      const rows = yield* run("read a source", () =>
        query(
          `SELECT *, CASE WHEN ${available} THEN true ELSE false END AS available
          FROM sources WHERE id = $1`,
          [id],
        ),
      )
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
      const extra = options.columns?.(value) ?? {}
      const insert = Object.entries(extra.insert ?? {})
      const update = Object.entries(extra.update ?? {})
      const base: [string, PostgresValue][] = [
        ["id", value.id],
        ["provider", value.provider],
        ["key", value.key],
        ["url", value.url],
        ["name", value.name],
        ["image", value.image],
        ["links", json(value.links)],
        ["items", json(value.items)],
        ["feed", value.feed === null ? null : json(value.feed)],
        ["validators", json(value.validators)],
        ["refreshed_at", value.refreshedAt],
        ["created_at", value.createdAt],
      ]
      const columns = [...base, ...insert]
      const updates = ["name", "image", "links", "items", "feed", "validators", "refreshed_at"].map(
        (name) => `${name} = EXCLUDED.${name}`,
      )
      const sql = `INSERT INTO sources (${columns.map(([name]) => column(name)).join(", ")})
        VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})
        ON CONFLICT (id) DO UPDATE SET ${[
          ...updates,
          ...update.map(([name], index) => `${column(name)} = $${columns.length + index + 1}`),
        ].join(", ")}`
      return run("save a source", () =>
        query(sql, [...columns.map(([, v]) => v), ...update.map(([, v]) => v)]),
      ).pipe(Effect.asVoid)
    },
    getResults: (keys) =>
      Effect.forEach(chunks(keys, 1000), (chunk) =>
        run("read step results", () =>
          query(
            `SELECT key, value FROM results WHERE key IN (${chunk
              .map((_, index) => `$${index + 1}`)
              .join(", ")})`,
            chunk,
          ),
        ).pipe(
          Effect.flatMap((rows) => decodeResults(rows).pipe(Effect.mapError(corrupt("results")))),
        ),
      ).pipe(Effect.map((pages) => new Map(pages.flat().map((row) => [row.key, row.value])))),
    putResults: Effect.fn("postgres.putResults")(function* (entries) {
      if (entries.size === 0) return
      const now = yield* Clock.currentTimeMillis
      yield* Effect.forEach(chunks([...entries], 500), (chunk) => {
        const values = chunk.flatMap(([key, value]) => [key, value, now])
        const rows = chunk.map(
          (_, index) => `($${index * 3 + 1}, $${index * 3 + 2}, $${index * 3 + 3})`,
        )
        return run("save step results", () =>
          query(
            `INSERT INTO results (key, value, created_at) VALUES ${rows.join(", ")}
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, created_at = EXCLUDED.created_at`,
            values,
          ),
        )
      })
    }),
  }
}
