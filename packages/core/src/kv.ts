import { Effect, Schema } from "effect"
import { StorageError } from "./errors.ts"
import { Item } from "./schema.ts"
import type { Store } from "./store-core.ts"

/** A page of a KV listing: Cloudflare KV also returns expiration, metadata and cache status, which everyrss ignores. */
export type KvList =
  | {
      readonly keys: readonly { readonly name: string }[]
      readonly list_complete: false
      /** Pass it back to read the page after this one. */
      readonly cursor: string
    }
  | {
      readonly keys: readonly { readonly name: string }[]
      readonly list_complete: true
    }

/** A key-value namespace shaped like Cloudflare KV's: Workers KV, or any service that matches it. */
export interface KvNamespace {
  get(key: string, type: "text"): Promise<string | null>
  get<Value = unknown>(key: string, type: "json"): Promise<Value | null>
  put(key: string, value: string, options?: { readonly expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options?: { readonly prefix?: string; readonly cursor?: string }): Promise<KvList>
}

const StoredSourceValue = Schema.Struct({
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
  refreshedAt: Schema.NullOr(Schema.Finite),
  createdAt: Schema.Finite,
})
const decodeSource = Schema.decodeUnknownEffect(StoredSourceValue)
const encodeSource = Schema.encodeSync(Schema.fromJsonString(StoredSourceValue))

// Keys carry their kind, so a namespace can hold other keys too and every prefix lists one kind.
const aliasKey = (alias: string) => `alias/${alias}`
const sourceKey = (id: string) => `source/${id}`
const resultKey = (key: string) => `result/${key}`

// KV has no multi-key get that every service shares, and a Workers request opens six connections,
// so read and write that many keys at a time.
const concurrency = 6

/**
 * The engine's store on a KV namespace. Writes reach other locations eventually: an alias may be
 * visible before its source, so a reader adds the same source again under the same id, and saved
 * step results may lag, so a versioned step runs once more.
 */
export function kvStore(namespace: KvNamespace): Store {
  const run = <A>(what: string, query: () => Promise<A>) =>
    Effect.tryPromise({
      try: query,
      catch: () => new StorageError({ message: `Could not ${what}` }),
    })

  return {
    getAlias: (alias) =>
      run("read an alias", () => namespace.get(aliasKey(alias), "text")).pipe(
        Effect.map((value) => value ?? undefined),
      ),
    putAlias: (alias, id) =>
      run("save an alias", () => namespace.put(aliasKey(alias), id)).pipe(Effect.asVoid),
    getSource: (id) =>
      run("read a source", () => namespace.get(sourceKey(id), "json")).pipe(
        Effect.flatMap((value) =>
          value === null
            ? Effect.succeed(null)
            : decodeSource(value).pipe(
                Effect.mapError(() => new StorageError({ message: "Stored source is invalid" })),
              ),
        ),
        Effect.map((source) => source ?? undefined),
      ),
    putSource: (source) =>
      run("save a source", () => namespace.put(sourceKey(source.id), encodeSource(source))).pipe(
        Effect.asVoid,
      ),
    getResults: (keys) =>
      Effect.forEach(
        keys,
        (key) =>
          run("read step results", () => namespace.get(resultKey(key), "text")).pipe(
            Effect.map((value) => [key, value] as const),
          ),
        { concurrency },
      ).pipe(
        Effect.map(
          (entries) =>
            new Map(
              entries.flatMap(([key, value]) => (value === null ? [] : [[key, value] as const])),
            ),
        ),
      ),
    putResults: (entries) =>
      Effect.forEach(
        entries,
        ([key, value]) => run("save step results", () => namespace.put(resultKey(key), value)),
        { concurrency },
      ).pipe(Effect.asVoid),
  }
}
