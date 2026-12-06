import { fromStore, fromStoreLookup } from "./async.ts"
import type { StoredSource } from "./schema.ts"
import type { Store } from "./store-core.ts"

/** A store from async functions, such as over a database the built-in stores don't cover. */
export interface StoreDefinition {
  getAlias(alias: string): Promise<string | undefined>
  putAlias(alias: string, sourceId: string): Promise<void>
  /** Throw `NotFound` for sources taken down, so they aren't added again. */
  getSource(id: string): Promise<StoredSource | undefined>
  putSource(source: StoredSource): Promise<void>
  /** Saved step results by key; leave missing keys out. */
  getResults(keys: readonly string[]): Promise<ReadonlyMap<string, string>>
  putResults(entries: ReadonlyMap<string, string>): Promise<void>
}

/** Turns async functions into a store for `createEngine()`. Rejections become `StorageError`s. */
export function defineStore(definition: StoreDefinition): Store {
  return {
    getAlias: (alias) => fromStore("Reading an alias", () => definition.getAlias(alias)),
    putAlias: (alias, id) => fromStore("Saving an alias", () => definition.putAlias(alias, id)),
    getSource: (id) => fromStoreLookup("Reading a source", () => definition.getSource(id)),
    putSource: (source) => fromStore("Saving a source", () => definition.putSource(source)),
    getResults: (keys) => fromStore("Reading step results", () => definition.getResults(keys)),
    putResults: (entries) => fromStore("Saving step results", () => definition.putResults(entries)),
  }
}

export {
  d1Store,
  memoryStore,
  schema,
  type D1Options,
  type SqlDatabase,
  type SqlStatement,
  type SqlValue,
  type Store,
} from "./store-core.ts"
