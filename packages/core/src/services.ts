import { Context, Effect, Layer } from "effect"
import { customAlphabet } from "nanoid"
import { FetchHttpClient, HttpBody, HttpClient } from "effect/unstable/http"
import { StorageError, UpstreamError } from "./errors.ts"
import type { Forbidden } from "./errors.ts"
import type { CacheEntry, Item, Principal, Source } from "./schema.ts"

const nanoid = customAlphabet("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz", 21)

export class Storage extends Context.Service<
  Storage,
  {
    readonly listSources: Effect.Effect<readonly Source[], StorageError>
    getSource(id: string): Effect.Effect<Source | undefined, StorageError>
    createSource(source: Source): Effect.Effect<Source, StorageError>
    deleteSource(id: string): Effect.Effect<boolean, StorageError>
    readItems(sourceId: string): Effect.Effect<readonly Item[], StorageError>
    writeItems(
      sourceId: string,
      items: readonly Item[],
      removed?: readonly string[],
    ): Effect.Effect<void, StorageError>
    getCache(cacheKey: string): Effect.Effect<CacheEntry | undefined, StorageError>
    putCache(entry: CacheEntry, owner: string): Effect.Effect<boolean, StorageError>
    claimCache(
      cacheKey: string,
      owner: string,
      now: number,
      until: number,
    ): Effect.Effect<boolean, StorageError>
    releaseCache(cacheKey: string, owner: string): Effect.Effect<void, StorageError>
    pruneCache(before: number): Effect.Effect<void, StorageError>
    getCooldown(backendKey: string): Effect.Effect<number, StorageError>
    setCooldown(backendKey: string, until: number): Effect.Effect<void, StorageError>
  }
>()("@feedbrew/core/Storage") {}

export type StorageAdapter = Layer.Layer<Storage>

export interface HttpReply {
  readonly status: number
  readonly text: string
  readonly headers: Readonly<Record<string, string>>
}

export class Http extends Context.Service<
  Http,
  {
    get(
      url: string,
      headers?: Readonly<Record<string, string>>,
    ): Effect.Effect<HttpReply, UpstreamError>
    /** Optional for existing read-only adapters; required by OAuth retrieval backends. */
    post?(
      url: string,
      body: string,
      headers?: Readonly<Record<string, string>>,
    ): Effect.Effect<HttpReply, UpstreamError>
  }
>()("@feedbrew/core/Http") {
  static readonly layer = Layer.effect(
    Http,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      return Http.of({
        post: Effect.fn("Http.post")(
          function* (url, body, headers = {}) {
            const response = yield* client.post(url, {
              headers,
              body: HttpBody.text(body, headers["content-type"] ?? "text/plain"),
            })
            const text = yield* response.text
            if (text.length > 8_000_000)
              return yield* new UpstreamError({ message: "Upstream response is too large" })
            return { status: response.status, headers: response.headers, text }
          },
          Effect.timeout("10 seconds"),
          Effect.mapError(
            () => new UpstreamError({ message: "Could not read the upstream response" }),
          ),
        ),
        get: Effect.fn("Http.get")(
          function* (url, headers = {}) {
            const response = yield* client.get(url, { headers })
            const text = yield* response.text
            if (text.length > 8_000_000)
              return yield* new UpstreamError({ message: "Upstream response is too large" })
            return { status: response.status, headers: response.headers, text }
          },
          Effect.timeout("10 seconds"),
          Effect.mapError(
            () => new UpstreamError({ message: "Could not read the upstream response" }),
          ),
        ),
      })
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer))
}

export class Crypto extends Context.Service<
  Crypto,
  {
    id: Effect.Effect<string>
    hash(value: string): Effect.Effect<string, StorageError>
  }
>()("@feedbrew/core/Crypto") {
  static readonly layer = Layer.succeed(Crypto, {
    id: Effect.sync(() => nanoid()),
    hash: (value) =>
      Effect.tryPromise({
        try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
        catch: () => new StorageError({ message: "Could not hash data" }),
      }).pipe(
        Effect.map((buffer) =>
          Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join(""),
        ),
      ),
  })
}

export type Action = "urls:read" | "urls:write" | "feeds:read"
export interface Policy {
  authorize(principal: Principal, action: Action, resource: string): Effect.Effect<void, Forbidden>
}
