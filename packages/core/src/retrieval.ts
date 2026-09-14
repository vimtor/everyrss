import { Clock, Effect, Schema } from "effect"
import { FallbackError, RateLimited, RetrievalFailure, UpstreamError } from "./errors.ts"
import type { FeedBrewError } from "./errors.ts"
import type { PluginContext, SourceBackend, SourceProvider } from "./plugin.ts"
import { FeedImage, FetchedItems, Name } from "./schema.ts"
import type { Source } from "./schema.ts"
import { Crypto, Http, Storage } from "./services.ts"
import { json } from "./cache.ts"

export const SourceSnapshot = Schema.Struct({
  backend: Schema.String,
  etag: Schema.NullOr(Schema.String),
  lastModified: Schema.NullOr(Schema.String),
  image: Schema.optionalKey(Schema.NullOr(FeedImage)),
})

const Resolved = Schema.Struct({ upstreamKey: Schema.String, url: Schema.String, name: Name })
const isRecoverable = Schema.is(RetrievalFailure)

export const retriever = Effect.gen(function* () {
  const storage = yield* Storage
  const http = yield* Http
  const crypto = yield* Crypto
  const context: PluginContext = { http, now: Clock.currentTimeMillis }

  const attempt = Effect.fn("Retriever.attempt")(
    function* <A>(
      provider: SourceProvider,
      backends: readonly SourceBackend[],
      run: (backend: SourceBackend) => Effect.Effect<A, FeedBrewError>,
    ) {
      const failures: { backend: string; error: RetrievalFailure }[] = []
      let retryAt: number | undefined
      for (let round = 0; round <= (provider.retryCount ?? 0); round++) {
        if (round > 0) yield* Effect.sleep((provider.retryDelay ?? 100) * 2 ** (round - 1))
        for (const backend of backends) {
          const backendKey = yield* crypto.hash(json([provider.id, backend.id, backend.revision]))
          const now = yield* Clock.currentTimeMillis
          const until = yield* storage.getCooldown(backendKey)
          if (until > now) {
            retryAt = Math.min(retryAt ?? Infinity, until)
            failures.push({
              backend: backend.id,
              error: new RateLimited({
                message: "Backend is cooling down",
                retryAfter: until - now,
              }),
            })
            continue
          }
          const result = yield* run(backend).pipe(
            Effect.timeout("8 seconds"),
            Effect.catchTag("TimeoutError", () =>
              Effect.fail(new UpstreamError({ message: "Retrieval backend timed out" })),
            ),
            Effect.match({
              onSuccess: (value) => ({ _tag: "Success", value }) as const,
              onFailure: (error) => ({ _tag: "Failure", error }) as const,
            }),
          )
          if (result._tag === "Success") return { value: result.value, retryAt }
          if (!isRecoverable(result.error)) return yield* result.error
          if (result.error._tag === "RateLimited") {
            yield* storage.setCooldown(
              backendKey,
              (yield* Clock.currentTimeMillis) + result.error.retryAfter,
            )
          }
          retryAt = Math.min(
            retryAt ?? Infinity,
            (yield* Clock.currentTimeMillis) +
              (result.error._tag === "RateLimited" ? result.error.retryAfter : 30_000),
          )
          failures.push({ backend: backend.id, error: result.error })
        }
      }
      return yield* new FallbackError({
        message: `All retrieval backends failed for ${provider.id}`,
        failures,
      })
    },
    Effect.timeout("20 seconds"),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(new UpstreamError({ message: "Retrieval exceeded the request budget" })),
    ),
  )

  const resolve = Effect.fn("Retriever.resolve")(function* (provider: SourceProvider, url: URL) {
    const result = yield* attempt(
      provider,
      provider.backends.filter((backend) => backend.matches(url)),
      (backend) =>
        backend.resolve(url, context).pipe(
          Effect.flatMap(Schema.decodeEffect(Resolved)),
          Effect.mapError((error) =>
            error._tag === "SchemaError"
              ? new UpstreamError({ message: "Backend returned an invalid canonical URL" })
              : error,
          ),
        ),
    )
    return result.value
  })

  const fetch = Effect.fn("Retriever.fetch")(function* (
    provider: SourceProvider,
    source: Source,
    previous: typeof SourceSnapshot.Type | undefined,
  ) {
    const retained = yield* storage.readItems(source.id)
    const result = yield* attempt(provider, provider.backends, (backend) =>
      Effect.gen(function* () {
        const identity = json([backend.id, backend.revision])
        const own = previous?.backend === identity ? previous : undefined
        const response = yield* backend.fetch(
          source,
          {
            etag: own?.etag ?? undefined,
            lastModified: own?.lastModified ?? undefined,
            items: retained,
          },
          context,
        )
        if (response.items === null && !own)
          return yield* new UpstreamError({
            message: "Backend returned 304 without its own cached representation",
          })
        if (!Number.isFinite(response.freshFor) || response.freshFor < 0)
          return yield* new UpstreamError({ message: "Backend returned invalid freshness" })
        const items =
          response.items === null
            ? null
            : yield* Schema.decodeEffect(FetchedItems)(response.items).pipe(
                Effect.mapError(
                  () => new UpstreamError({ message: "Backend returned invalid items" }),
                ),
              )
        if (items?.some((item) => item.sourceId !== source.id))
          return yield* new UpstreamError({ message: "Backend returned items for another URL" })
        const removed = yield* Schema.decodeEffect(
          Schema.Array(Schema.String.check(Schema.isMinLength(1))),
        )(response.removed ?? []).pipe(
          Effect.mapError(
            () => new UpstreamError({ message: "Backend returned invalid removals" }),
          ),
        )
        const incoming = new Set(items?.map((item) => item.upstreamKey))
        if ((items === null && removed.length > 0) || removed.some((key) => incoming.has(key)))
          return yield* new UpstreamError({ message: "Backend returned conflicting removals" })
        const image = yield* Schema.decodeEffect(Schema.NullOr(FeedImage))(
          response.image === undefined
            ? items === null
              ? (own?.image ?? null)
              : null
            : response.image,
        ).pipe(
          Effect.mapError(() => new UpstreamError({ message: "Backend returned invalid artwork" })),
        )
        return {
          items,
          removed,
          value: {
            backend: identity,
            image,
            etag: response.etag ?? (items === null ? (own?.etag ?? null) : null),
            lastModified:
              response.lastModified ?? (items === null ? (own?.lastModified ?? null) : null),
          },
          freshFor: response.freshFor,
        }
      }),
    )
    const freshFor =
      result.retryAt === undefined
        ? result.value.freshFor
        : Math.min(
            result.value.freshFor,
            Math.max(0, result.retryAt - (yield* Clock.currentTimeMillis)),
          )
    return { ...result.value, freshFor }
  })

  return { resolve, fetch }
})
