import { Effect } from "effect"
import type { NotFound, StorageError } from "./errors.ts"
import type { StoredSource } from "./schema.ts"

/** What the engine persists. Hosting concerns such as scheduling live outside it. */
export interface Store {
  getAlias(alias: string): Effect.Effect<string | undefined, StorageError>
  putAlias(alias: string, sourceId: string): Effect.Effect<void, StorageError>
  /** Fails with NotFound for sources taken down, so they aren't added again. */
  getSource(id: string): Effect.Effect<StoredSource | undefined, StorageError | NotFound>
  putSource(source: StoredSource): Effect.Effect<void, StorageError>
  /** Saved step results by key; missing keys are absent. */
  getResults(keys: readonly string[]): Effect.Effect<ReadonlyMap<string, string>, StorageError>
  putResults(entries: ReadonlyMap<string, string>): Effect.Effect<void, StorageError>
}

/** Keeps everything in memory, for scripts, tests and the CLI. */
export function memoryStore(): Store {
  const aliases = new Map<string, string>()
  const sources = new Map<string, StoredSource>()
  const results = new Map<string, string>()
  return {
    getAlias: (alias) => Effect.sync(() => aliases.get(alias)),
    putAlias: (alias, id) => Effect.sync(() => void aliases.set(alias, id)),
    getSource: (id) => Effect.sync(() => sources.get(id)),
    putSource: (source) => Effect.sync(() => void sources.set(source.id, source)),
    getResults: (keys) =>
      Effect.sync(
        () =>
          new Map(keys.flatMap((key) => (results.has(key) ? [[key, results.get(key) ?? ""]] : []))),
      ),
    putResults: (entries) =>
      Effect.sync(() => {
        for (const [key, value] of entries) results.set(key, value)
      }),
  }
}

export { durableObjectStore, type SqlCursor, type SqlStorage } from "./durable-object.ts"
export { d1Store, type D1Options, type SqlDatabase, type SqlStatement } from "./d1.ts"
export { kvStore, type KvList, type KvNamespace } from "./kv.ts"
export { schema, type SqlValue } from "./sql.ts"
export {
  postgresStore,
  postgresSchema,
  type PostgresClient,
  type PostgresOptions,
  type PostgresValue,
} from "./postgres.ts"
export {
  sqliteStore,
  type SqliteDatabase,
  type SqliteOptions,
  type SqliteStatement,
} from "./sqlite.ts"
