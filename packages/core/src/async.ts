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

/**
 * Plugin callbacks may return an Effect or a Promise. Promises that reject with an everyrss error
 * keep it; anything else becomes an UpstreamError naming what failed.
 */
export const toEffect = <A>(
  value: Effect.Effect<A, EveryRssError> | Promise<A>,
  what: string,
): Effect.Effect<A, EveryRssError> =>
  Effect.isEffect(value)
    ? value
    : Effect.tryPromise({
        try: () => value,
        catch: (error) =>
          isEveryRssError(error) ? error : new UpstreamError({ message: `${what} failed` }),
      })
