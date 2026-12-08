import { Clock, Effect, Schema } from "effect"
import type { Cause } from "effect"
import { InvalidInput, NotFound, StorageError } from "./errors.ts"
import { Item } from "./schema.ts"
import type { StoredSource } from "./schema.ts"
import type { Store } from "./store-core.ts"

export type SqlValue = string | number | null

/** The tables the SQLite stores use. Run it once, or copy it into your migrations and add your own columns. */
export const schema = `CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  key TEXT NOT NULL,
  url TEXT NOT NULL,
  name TEXT NOT NULL,
  image TEXT,
  links TEXT NOT NULL DEFAULT '[]',
  items TEXT NOT NULL,
  feed TEXT,
  validators TEXT NOT NULL DEFAULT '{}',
  refreshed_at REAL,
  created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS aliases (
  alias TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS aliases_source ON aliases(source_id);
CREATE TABLE IF NOT EXISTS results (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  created_at REAL NOT NULL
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
  links: Schema.fromJsonString(Schema.Array(Schema.String)),
  items: Schema.fromJsonString(Schema.Array(Item)),
  feed: Schema.NullOr(Schema.fromJsonString(Schema.Array(Item))),
  validators: Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
  refreshed_at: Schema.NullOr(Schema.Finite),
  created_at: Schema.Finite,
  available: Schema.Finite,
})
const decodeRow = Schema.decodeUnknownEffect(Row)
const Results = Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String }))
const decodeResults = Schema.decodeUnknownEffect(Results)
const AliasRows = Schema.Array(Schema.Struct({ source_id: Schema.String }))
const decodeAliases = Schema.decodeUnknownEffect(AliasRows)
const encodeItems = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Item)))
const encodeLinks = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))
const encodeValidators = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
)

export const chunks = <A>(values: readonly A[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  )

export const column = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name))
    throw new InvalidInput({ message: `Not a column name: ${name}` })
  return name
}

export interface SourceColumns {
  readonly insert?: Readonly<Record<string, SqlValue>>
  readonly update?: Readonly<Record<string, SqlValue>>
}

export interface SqlStoreOptions {
  /** Extra columns saved with each source, such as a refresh schedule. `insert` only applies to new rows. */
  readonly columns?: (source: StoredSource) => SourceColumns
  /** A SQL condition for rows still available. Others read as not found, such as feeds taken down. */
  readonly available?: string
}

export interface SqlQuery {
  readonly query: string
  readonly values: readonly SqlValue[]
}

/** How the SQLite stores reach their database. Failures become StorageErrors. */
export interface SqlConnection {
  all(statement: SqlQuery): Effect.Effect<readonly unknown[], Cause.UnknownError>
  run(statement: SqlQuery): Effect.Effect<unknown, Cause.UnknownError>
  /** Runs the statements together, all or none where the database allows it. */
  batch(statements: readonly SqlQuery[]): Effect.Effect<unknown, Cause.UnknownError>
}

/** The statement that saves a source, upserting by id, with any extra columns of the caller's own. */
function sourceUpsert(value: StoredSource, extra: SourceColumns = {}): SqlQuery {
  const insert = Object.entries(extra.insert ?? {})
  const update = Object.entries(extra.update ?? {})
  const base: [string, SqlValue][] = [
    ["id", value.id],
    ["provider", value.provider],
    ["key", value.key],
    ["url", value.url],
    ["name", value.name],
    ["image", value.image],
    ["links", encodeLinks(value.links)],
    ["items", encodeItems(value.items)],
    ["feed", value.feed === null ? null : encodeItems(value.feed)],
    ["validators", encodeValidators(value.validators)],
    ["refreshed_at", value.refreshedAt],
    ["created_at", value.createdAt],
  ]
  const columns = [...base, ...insert]
  const updates = ["name", "image", "links", "items", "feed", "validators", "refreshed_at"].map(
    (name) => `${name} = excluded.${name}`,
  )
  const query = `INSERT INTO sources (${columns.map(([name]) => column(name)).join(", ")})
    VALUES (${columns.map(() => "?").join(", ")})
    ON CONFLICT (id) DO UPDATE SET ${[...updates, ...update.map(([name]) => `${column(name)} = ?`)].join(", ")}`
  const values = [...columns.map(([, v]) => v), ...update.map(([, v]) => v)]
  return { query, values }
}

const selectAlias = "SELECT source_id FROM aliases WHERE alias = ?"
const upsertAlias = "INSERT OR REPLACE INTO aliases (alias, source_id) VALUES (?, ?)"
const selectSource = (available: string) =>
  `SELECT *, CASE WHEN ${available} THEN 1 ELSE 0 END AS available FROM sources WHERE id = ?`
const selectResults = (count: number) =>
  `SELECT key, value FROM results WHERE key IN (${Array.from({ length: count }, () => "?").join(", ")})`
const upsertResults = (count: number) =>
  `INSERT OR REPLACE INTO results (key, value, created_at) VALUES ${Array.from(
    { length: count },
    () => "(?, ?, ?)",
  ).join(", ")}`

/** The engine's store on SQLite, shared by the D1, SQLite and Durable Objects stores. */
export function sqlStore(name: string, db: SqlConnection, options: SqlStoreOptions = {}): Store {
  const failed = (what: string) => () => new StorageError({ message: `Could not ${what}` })
  const corrupt = (what: string) => () => new StorageError({ message: `Stored ${what} is invalid` })
  const available = options.available ?? "1"

  return {
    getAlias: (alias) =>
      db.all({ query: selectAlias, values: [alias] }).pipe(
        Effect.mapError(failed("read an alias")),
        Effect.flatMap((rows) => decodeAliases(rows).pipe(Effect.mapError(corrupt("alias")))),
        Effect.map((rows) => rows[0]?.source_id),
      ),
    putAlias: (alias, id) =>
      db
        .run({ query: upsertAlias, values: [alias, id] })
        .pipe(Effect.mapError(failed("save an alias")), Effect.asVoid),
    getSource: Effect.fn(`${name}.getSource`)(function* (id) {
      const rows = yield* db
        .all({ query: selectSource(available), values: [id] })
        .pipe(Effect.mapError(failed("read a source")))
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
    putSource: (value) =>
      db
        .run(sourceUpsert(value, options.columns?.(value)))
        .pipe(Effect.mapError(failed("save a source")), Effect.asVoid),
    getResults: (keys) =>
      Effect.forEach(chunks(keys, 90), (chunk) =>
        db.all({ query: selectResults(chunk.length), values: chunk }).pipe(
          Effect.mapError(failed("read step results")),
          Effect.flatMap((rows) => decodeResults(rows).pipe(Effect.mapError(corrupt("results")))),
        ),
      ).pipe(Effect.map((pages) => new Map(pages.flat().map((row) => [row.key, row.value])))),
    putResults: Effect.fn(`${name}.putResults`)(function* (entries) {
      if (entries.size === 0) return
      const now = yield* Clock.currentTimeMillis
      // D1 and Durable Objects cap bound parameters near 100, so three per row leaves chunks of 30.
      const statements = chunks([...entries], 30).map((chunk) => ({
        query: upsertResults(chunk.length),
        values: chunk.flatMap(([key, value]) => [key, value, now]),
      }))
      yield* db.batch(statements).pipe(Effect.mapError(failed("save step results")))
    }),
  }
}
