import { Effect, Schema } from "effect"
import {
  InvalidInput,
  NotFound,
  RateLimited,
  StorageError,
  Unavailable,
  UpstreamError,
} from "./errors.ts"
import type { EveryRssError } from "./errors.ts"

const isEveryRssError = Schema.is(
  Schema.Union([InvalidInput, NotFound, RateLimited, StorageError, Unavailable, UpstreamError]),
)
const isNotFound = Schema.is(NotFound)
const isStorageError = Schema.is(StorageError)

/**
 * Runs Promise code from a plugin as an Effect. Everyrss errors it throws keep their meaning;
 * anything else becomes an UpstreamError naming what failed.
 */
export const fromPromise = <A>(
  what: string,
  run: () => A | Promise<A>,
): Effect.Effect<A, EveryRssError> =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (error) =>
      isEveryRssError(error) ? error : new UpstreamError({ message: `${what} failed` }),
  })

/** Runs Promise code from a store as an Effect. Anything thrown becomes a StorageError. */
export const fromStore = <A>(what: string, run: () => Promise<A>): Effect.Effect<A, StorageError> =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      isStorageError(error) ? error : new StorageError({ message: `${what} failed` }),
  })

/** Like `fromStore`, but a thrown NotFound stays one, for sources taken down. */
export const fromStoreLookup = <A>(
  what: string,
  run: () => Promise<A>,
): Effect.Effect<A, StorageError | NotFound> =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      isNotFound(error) || isStorageError(error)
        ? error
        : new StorageError({ message: `${what} failed` }),
  })
