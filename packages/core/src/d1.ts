import { Clock, Effect, Schema } from "effect"
import { InvalidInput, NotFound, StorageError } from "./errors.ts"
import { Item } from "./schema.ts"
import type { StoredSource } from "./schema.ts"
import type { Store } from "./store-core.ts"

export type SqlValue = string | number | null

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
  readonly columns?: (source: StoredSource) => {
    readonly insert?: Readonly<Record<string, SqlValue>>
    readonly update?: Readonly<Record<string, SqlValue>>
  }
  /** A SQL condition for rows still available. Others read as not found, such as feeds taken down. */
  readonly available?: string
}

/** The tables `d1Store` uses. Run it once, or copy it into your migrations and add your own columns. */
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

const chunks = <A>(values: readonly A[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  )
const column = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name))
    throw new InvalidInput({ message: `Not a column name: ${name}` })
  return name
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
      run("read an alias", () =>
        db.prepare("SELECT source_id FROM aliases WHERE alias = ?").bind(alias).all(),
      ).pipe(
        Effect.flatMap((page) => decodeAliases(page.results)),
        Effect.mapError((error) => (error._tag === "StorageError" ? error : corrupt("alias")())),
        Effect.map((rows) => rows[0]?.source_id),
      ),
    putAlias: (alias, id) =>
      run("save an alias", () =>
        db
          .prepare("INSERT OR REPLACE INTO aliases (alias, source_id) VALUES (?, ?)")
          .bind(alias, id)
          .run(),
      ).pipe(Effect.asVoid),
    getSource: Effect.fn("d1.getSource")(function* (id) {
      const page = yield* run("read a source", () =>
        db
          .prepare(
            `SELECT *, CASE WHEN ${available} THEN 1 ELSE 0 END AS available FROM sources WHERE id = ?`,
          )
          .bind(id)
          .all(),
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
      const extra = options.columns?.(value) ?? {}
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
      const sql = `INSERT INTO sources (${columns.map(([name]) => column(name)).join(", ")})
        VALUES (${columns.map(() => "?").join(", ")})
        ON CONFLICT (id) DO UPDATE SET ${[...updates, ...update.map(([name]) => `${column(name)} = ?`)].join(", ")}`
      return run("save a source", () =>
        db
          .prepare(sql)
          .bind(...columns.map(([, v]) => v), ...update.map(([, v]) => v))
          .run(),
      ).pipe(Effect.asVoid)
    },
    getResults: (keys) =>
      Effect.forEach(chunks(keys, 90), (chunk) =>
        run("read step results", () =>
          db
            .prepare(
              `SELECT key, value FROM results WHERE key IN (${chunk.map(() => "?").join(", ")})`,
            )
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
      const insert = db.prepare(
        "INSERT OR REPLACE INTO results (key, value, created_at) VALUES (?, ?, ?)",
      )
      yield* run("save step results", () =>
        db.batch([...entries].map(([key, value]) => insert.bind(key, value, now))),
      )
    }),
  }
}
