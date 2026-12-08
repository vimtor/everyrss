import { Schema } from "effect"
import { InvalidInput } from "./errors.ts"
import { Item } from "./schema.ts"
import type { StoredSource } from "./schema.ts"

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
export const decodeRow = Schema.decodeUnknownEffect(Row)
const Results = Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String }))
export const decodeResults = Schema.decodeUnknownEffect(Results)
const AliasRows = Schema.Array(Schema.Struct({ source_id: Schema.String }))
export const decodeAliases = Schema.decodeUnknownEffect(AliasRows)
export const encodeItems = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Item)))
export const encodeLinks = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))
export const encodeValidators = Schema.encodeSync(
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

/** The statement that saves a source, upserting by id, with any extra columns of the caller's own. */
export function sourceUpsert(value: StoredSource, extra: SourceColumns = {}) {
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

export const selectAlias = "SELECT source_id FROM aliases WHERE alias = ?"
export const upsertAlias = "INSERT OR REPLACE INTO aliases (alias, source_id) VALUES (?, ?)"
export const selectSource = (available: string) =>
  `SELECT *, CASE WHEN ${available} THEN 1 ELSE 0 END AS available FROM sources WHERE id = ?`
export const selectResults = (count: number) =>
  `SELECT key, value FROM results WHERE key IN (${Array.from({ length: count }, () => "?").join(", ")})`
export const upsertResult =
  "INSERT OR REPLACE INTO results (key, value, created_at) VALUES (?, ?, ?)"
export const upsertResults = (count: number) =>
  `INSERT OR REPLACE INTO results (key, value, created_at) VALUES ${Array.from(
    { length: count },
    () => "(?, ?, ?)",
  ).join(", ")}`
