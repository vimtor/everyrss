import { Clock, Effect, Schema } from "effect"
import { StorageError, Unavailable } from "./errors.ts"
import type { FeedBrewError } from "./errors.ts"
import { Crypto, Storage } from "./services.ts"

export const json = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

export function canonical(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) return value.map(canonical)
  if (Schema.is(Schema.Record(Schema.String, Schema.Json))(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    )
  }
  return value
}

export interface Computed<A> {
  readonly value: A
  readonly freshFor: number
}

export const cacheLayer = Effect.gen(function* () {
  const storage = yield* Storage
  const crypto = yield* Crypto

  const memo = <A>(
    cacheKey: string,
    schema: Schema.Codec<A>,
    compute: (previous: A | undefined) => Effect.Effect<Computed<A>, FeedBrewError>,
  ) =>
    Effect.gen(function* () {
      const codec = Schema.fromJsonString(schema)
      const decode = (value: string) =>
        Schema.decodeEffect(codec)(value).pipe(
          Effect.mapError(() => new StorageError({ message: "Invalid cached data" })),
        )
      let now = yield* Clock.currentTimeMillis
      let entry = yield* storage.getCache(cacheKey)
      if (entry && entry.freshUntil > now) return yield* decode(entry.value)

      const owner = yield* crypto.id
      let claimed = false
      for (let attempt = 0; attempt < 120; attempt++) {
        now = yield* Clock.currentTimeMillis
        claimed = yield* storage.claimCache(cacheKey, owner, now, now + 30_000)
        if (claimed) break
        yield* Effect.sleep("100 millis")
        entry = yield* storage.getCache(cacheKey)
        if (entry && entry.freshUntil > now) return yield* decode(entry.value)
      }
      if (!claimed) {
        if (entry) return yield* decode(entry.value)
        return yield* new Unavailable({ message: "Content is being prepared; retry shortly" })
      }

      return yield* Effect.gen(function* () {
        // Recheck after acquiring the lease: another reader may have just published.
        entry = yield* storage.getCache(cacheKey)
        now = yield* Clock.currentTimeMillis
        if (entry && entry.freshUntil > now) return yield* decode(entry.value)
        const previous = entry ? yield* decode(entry.value) : undefined
        const result = yield* compute(previous).pipe(
          Effect.timeout("25 seconds"),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(
              new Unavailable({ message: "Content processing exceeded the request budget" }),
            ),
          ),
        )
        const value = yield* Schema.encodeEffect(codec)(result.value).pipe(
          Effect.mapError(
            () => new StorageError({ message: "Plugin produced invalid cache data" }),
          ),
        )
        const completed = yield* Clock.currentTimeMillis
        const published = yield* storage.putCache(
          {
            cacheKey,
            value,
            freshUntil: completed + Math.max(0, result.freshFor),
            updatedAt: completed,
          },
          owner,
        )
        if (!published)
          return yield* new Unavailable({ message: "Computation was superseded; retry shortly" })
        return result.value
      }).pipe(
        Effect.catchTag(["UpstreamError", "Unavailable", "RateLimited", "FallbackError"], (error) =>
          Effect.gen(function* () {
            if (!entry) return yield* error
            yield* Effect.logWarning(error.message)
            // Back off failed revalidations while preserving the last successful payload.
            const time = yield* Clock.currentTimeMillis
            yield* storage.putCache({ ...entry, freshUntil: time + 30_000 }, owner)
            return yield* decode(entry.value)
          }),
        ),
        Effect.ensuring(storage.releaseCache(cacheKey, owner).pipe(Effect.orDie)),
      )
    })

  const fingerprint = (value: Schema.Json) => crypto.hash(json(canonical(value)))
  return { memo, fingerprint }
})
