import { Context, Schema } from "effect"
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
  OpenApi,
} from "effect/unstable/httpapi"
import {
  CreateUrl,
  Errors,
  Identifier,
  InvalidInput,
  JsonObject,
  UrlInfo,
  UrlPage,
} from "@myfeed/core"
import type { Principal, Renderer } from "@myfeed/core"
import { simplifySchema } from "./openapi.ts"

export class CurrentPrincipal extends Context.Service<CurrentPrincipal, Principal>()(
  "@myfeed/api/CurrentPrincipal",
) {}

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentPrincipal }
>()("@myfeed/api/Authentication", {
  error: Errors,
  security: { basic: HttpApiSecurity.basic },
}) {}

export class FeedAccess extends HttpApiMiddleware.Service<
  FeedAccess,
  { provides: CurrentPrincipal }
>()("@myfeed/api/FeedAccess", { error: Errors }) {}
export class Validation extends HttpApiMiddleware.Service<Validation>()("@myfeed/api/Validation", {
  error: InvalidInput,
}) {}

export { UrlInfo, UrlPage, FeedLink } from "@myfeed/core"

const limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
const feedQuery = { limit: Schema.optionalKey(limit), token: Schema.optionalKey(Schema.String) }

export function createContract(renderers: readonly Renderer[] = []) {
  const format =
    renderers.length === 0
      ? Schema.String
      : Schema.Literals(renderers.map((renderer) => renderer.id))
  const representations =
    renderers.length === 0
      ? [Schema.String.pipe(HttpApiSchema.asText({ contentType: "application/rss+xml" }))]
      : renderers.map((renderer) =>
          Schema.String.pipe(
            HttpApiSchema.asText({ contentType: renderer.contentType.split(";")[0]! }),
          ),
        )
  return HttpApi.make("MyFeed")
    .add(
      HttpApiGroup.make("urls", { topLevel: true })
        .add(
          HttpApiEndpoint.post("createUrl", "/api/urls", {
            payload: CreateUrl,
            success: UrlInfo,
            error: Errors,
          }),
          HttpApiEndpoint.get("listUrls", "/api/urls", {
            query: { limit: Schema.optionalKey(limit), after: Schema.optionalKey(Identifier) },
            success: UrlPage,
            error: Errors,
          }),
          HttpApiEndpoint.get("getUrl", "/api/urls/:id", {
            params: { id: Identifier },
            success: UrlInfo,
            error: Errors,
          }),
          HttpApiEndpoint.delete("deleteUrl", "/api/urls/:id", {
            params: { id: Identifier },
            success: Schema.Void.pipe(HttpApiSchema.status(204)),
            error: Errors,
          }),
        )
        .middleware(Authentication),
      HttpApiGroup.make("tokens", { topLevel: true })
        .add(
          HttpApiEndpoint.post("createReadToken", "/api/tokens", {
            payload: Schema.Struct({ feedId: Identifier }),
            success: Schema.Struct({
              id: Identifier,
              token: Schema.String,
              feedId: Identifier,
            }).pipe(HttpApiSchema.status(201)),
            error: Errors,
          }),
          HttpApiEndpoint.delete("revokeReadToken", "/api/tokens/:id", {
            params: { id: Identifier },
            success: Schema.Void.pipe(HttpApiSchema.status(204)),
            error: Errors,
          }),
        )
        .middleware(Authentication),
      HttpApiGroup.make("feeds", { topLevel: true })
        .add(
          HttpApiEndpoint.get("renderFeed", "/f/:id/:format", {
            params: { id: Identifier, format },
            query: feedQuery,
            success: [...representations, Schema.Void.pipe(HttpApiSchema.status(304))],
            error: Errors,
          }),
          HttpApiEndpoint.get("defaultFeed", "/f/:id", {
            params: { id: Identifier },
            query: feedQuery,
            success: Schema.Void.pipe(HttpApiSchema.status(302)),
            error: Errors,
          }),
        )
        .middleware(FeedAccess),
      HttpApiGroup.make("system", { topLevel: true }).add(
        HttpApiEndpoint.get("health", "/health", {
          success: Schema.Struct({ status: Schema.Literal("ok") }),
        }),
      ),
    )
    .middleware(Validation)
    .annotate(OpenApi.Transform, (spec) => simplifySchema(Schema.decodeSync(JsonObject)(spec)))
}

export const Api = createContract()
