import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiMiddleware } from "effect/unstable/httpapi"
import { CreateUrl, Engine, InvalidInput, Unauthorized } from "@feedbrew/core"
import type { AuthAdapter, Registry } from "@feedbrew/core"
import {
  Authentication,
  createContract,
  CurrentPrincipal,
  FeedAccess,
  Validation,
} from "./contract.ts"

export function httpLayer(registry: Registry, auth: AuthAdapter) {
  const api = createContract(registry.renderers, auth)
  const validation = HttpApiMiddleware.layerSchemaErrorTransform(Validation, (error) => {
    const responseFailure = error.kind === "Body" || error.kind === "ResponseHeaders"
    return Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          _tag: responseFailure ? "StorageError" : "InvalidInput",
          message: responseFailure
            ? "Response validation failed"
            : `${error.kind}: ${error.cause.message}`,
        },
        { status: responseFailure ? 500 : 400 },
      ),
    )
  })
  const authenticate = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const web = yield* HttpServerRequest.toWeb(request).pipe(
      Effect.mapError(() => new InvalidInput({ message: "Invalid HTTP request" })),
    )
    return yield* auth.authenticate(web)
  })
  const authLayer = Layer.succeed(
    Authentication,
    Effect.fn("Authentication")(function* (effect) {
      const principal = yield* authenticate
      if (principal.role === "anonymous")
        return yield* new Unauthorized({ message: "Authentication is required" })
      return yield* Effect.provideService(effect, CurrentPrincipal, principal)
    }),
  )
  const accessLayer = Layer.succeed(
    FeedAccess,
    Effect.fn("FeedAccess")(function* (effect) {
      return yield* Effect.provideService(effect, CurrentPrincipal, yield* authenticate)
    }),
  )

  const urls = HttpApiBuilder.group(
    api,
    "urls",
    Effect.fn(function* (handlers) {
      const engine = yield* Engine
      return handlers
        .handle(
          "createUrl",
          Effect.fn(function* ({ request }) {
            const raw = yield* request.json.pipe(
              Effect.mapError(() => new InvalidInput({ message: "Invalid JSON body" })),
            )
            const input = yield* Schema.decodeUnknownEffect(CreateUrl)(raw, {
              onExcessProperty: "error",
            }).pipe(Effect.mapError((cause) => new InvalidInput({ message: cause.message })))
            return yield* engine.createUrl(yield* CurrentPrincipal, input)
          }),
        )
        .handle(
          "listUrls",
          Effect.fn(function* ({ query }) {
            const urls = yield* engine.listUrls(yield* CurrentPrincipal)
            const remaining = urls.filter(
              (url) => query.after === undefined || url.id > query.after,
            )
            const items = remaining.slice(0, query.limit ?? 50)
            return {
              items,
              next: remaining.length > items.length ? (items.at(-1)?.id ?? null) : null,
            }
          }),
        )
        .handle(
          "getUrl",
          Effect.fn(function* ({ params }) {
            return yield* engine.getUrl(yield* CurrentPrincipal, params.id)
          }),
        )
        .handle(
          "deleteUrl",
          Effect.fn(function* ({ params }) {
            return yield* engine.deleteUrl(yield* CurrentPrincipal, params.id)
          }),
        )
    }),
  ).pipe(Layer.provide(authLayer))

  const catalog = HttpApiBuilder.group(
    api,
    "catalog",
    Effect.fn(function* (handlers) {
      const engine = yield* Engine
      return handlers.handle(
        "listFeeds",
        Effect.fn(function* ({ query }) {
          const feeds = yield* engine.listFeeds(yield* CurrentPrincipal)
          const remaining = feeds.filter(
            (feed) => query.after === undefined || feed.id > query.after,
          )
          const items = remaining.slice(0, query.limit ?? 50)
          return {
            items,
            next: remaining.length > items.length ? (items.at(-1)?.id ?? null) : null,
          }
        }),
      )
    }),
  ).pipe(Layer.provide(authLayer))

  const feeds = HttpApiBuilder.group(
    api,
    "feeds",
    Effect.fn(function* (handlers) {
      const engine = yield* Engine
      return handlers
        .handleRaw(
          "renderFeed",
          Effect.fn(function* ({ params, query, request }) {
            const web = yield* HttpServerRequest.toWeb(request).pipe(
              Effect.mapError(() => new InvalidInput({ message: "Invalid HTTP request" })),
            )
            const principal = yield* CurrentPrincipal
            const result = yield* engine.render(principal, {
              id: params.id,
              format: params.format,
              limit: query.limit ?? 50,
              selfUrl: web.url,
            })
            const headers = {
              "content-type": result.contentType,
              etag: result.etag,
              "cache-control":
                result.visibility === "public" && principal.role === "anonymous"
                  ? "public, max-age=0, must-revalidate"
                  : "private, max-age=0, must-revalidate",
              "x-content-type-options": "nosniff",
            }
            const matches = request.headers["if-none-match"]
              ?.split(",")
              .some(
                (value) => value.trim() === "*" || value.trim().replace(/^W\//, "") === result.etag,
              )
            return matches
              ? HttpServerResponse.empty({ status: 304, headers })
              : HttpServerResponse.text(result.body, { headers })
          }),
        )
        .handleRaw(
          "defaultFeed",
          Effect.fn(function* ({ request, params }) {
            yield* engine.getFeed(yield* CurrentPrincipal, params.id)
            const web = yield* HttpServerRequest.toWeb(request).pipe(
              Effect.mapError(() => new InvalidInput({ message: "Invalid HTTP request" })),
            )
            const url = new URL(web.url)
            url.pathname = `${url.pathname.replace(/\/$/, "")}/${registry.renderers[0]!.id}`
            return HttpServerResponse.redirect(url.toString(), {
              status: 302,
              headers: { "cache-control": "no-store" },
            })
          }),
        )
    }),
  ).pipe(Layer.provide(accessLayer))

  const system = HttpApiBuilder.group(api, "system", (handlers) =>
    handlers.handle("health", () => Effect.succeed({ status: "ok" as const })),
  )
  return HttpApiBuilder.layer(api, { openapiPath: "/openapi.json" }).pipe(
    Layer.provide(Layer.mergeAll(urls, catalog, feeds, system).pipe(Layer.provide(validation))),
    Layer.provide(HttpServer.layerServices),
    Layer.provide(HttpRouter.disableLogger),
  )
}
