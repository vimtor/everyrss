import { Context, Schema } from "effect"
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  OpenApi,
} from "effect/unstable/httpapi"
import {
  CreateUrl,
  Errors,
  FeedPage,
  Identifier,
  InvalidInput,
  JsonObject,
  UrlInfo,
  UrlPage,
  UrlReference,
} from "@feedbrew/core"
import type { AuthAdapter, Principal, Renderer } from "@feedbrew/core"
import { simplifySchema } from "./openapi.ts"

export class CurrentPrincipal extends Context.Service<CurrentPrincipal, Principal>()(
  "@feedbrew/api/CurrentPrincipal",
) {}

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentPrincipal }
>()("@feedbrew/api/Authentication", {
  error: Errors,
}) {}

export class FeedAccess extends HttpApiMiddleware.Service<
  FeedAccess,
  { provides: CurrentPrincipal }
>()("@feedbrew/api/FeedAccess", { error: Errors }) {}
export class Validation extends HttpApiMiddleware.Service<Validation>()(
  "@feedbrew/api/Validation",
  {
    error: InvalidInput,
  },
) {}

export { UrlInfo, UrlPage, FeedLink, FeedPage } from "@feedbrew/core"

const limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
const feedQuery = { limit: Schema.optionalKey(limit) }

export function createContract(renderers: readonly Renderer[] = [], auth?: AuthAdapter) {
  const security = Object.keys(auth?.security ?? {}).map((name) => ({ [name]: [] }))
  const feedSecurity = {
    security: [{}, ...security],
    description:
      "Feeds are public by default. Private feeds require the configured authentication.",
  }
  const format =
    renderers.length === 0
      ? Schema.String
      : Schema.Literals(renderers.map((renderer) => renderer.id))
  const representations =
    renderers.length === 0
      ? [Schema.String.pipe(HttpApiSchema.asText({ contentType: "application/rss+xml" }))]
      : renderers.map((renderer) =>
          renderer.schema
            ? renderer.schema.pipe(
                HttpApiSchema.asJson({ contentType: renderer.contentType.split(";")[0]! }),
              )
            : Schema.String.pipe(
                HttpApiSchema.asText({ contentType: renderer.contentType.split(";")[0]! }),
              ),
        )
  return HttpApi.make("FeedBrew")
    .annotate(OpenApi.Title, "FeedBrew")
    .add(
      HttpApiGroup.make("urls", { topLevel: true })
        .add(
          HttpApiEndpoint.post("createUrl", "/api/urls", {
            payload: CreateUrl,
            success: UrlInfo,
            error: Errors,
          }).annotate(OpenApi.Override, { security }),
          HttpApiEndpoint.get("listUrls", "/api/urls", {
            query: { limit: Schema.optionalKey(limit), after: Schema.optionalKey(Identifier) },
            success: UrlPage,
            error: Errors,
          }).annotate(OpenApi.Override, { security }),
          HttpApiEndpoint.get("getUrl", "/api/urls/:id", {
            params: { id: Identifier },
            success: UrlInfo,
            error: Errors,
          }).annotate(OpenApi.Override, { security }),
          HttpApiEndpoint.delete("deleteUrl", "/api/urls/:id", {
            params: { id: UrlReference },
            success: Schema.Void.pipe(HttpApiSchema.status(204)),
            error: Errors,
          }).annotate(OpenApi.Override, { security }),
        )
        .middleware(Authentication),
      HttpApiGroup.make("catalog", { topLevel: true })
        .add(
          HttpApiEndpoint.get("listFeeds", "/api/feeds", {
            query: { limit: Schema.optionalKey(limit), after: Schema.optionalKey(Identifier) },
            success: FeedPage,
            error: Errors,
          }).annotate(OpenApi.Override, { security }),
        )
        .middleware(Authentication),
      HttpApiGroup.make("feeds", { topLevel: true })
        .add(
          HttpApiEndpoint.get("renderFeed", "/f/:id/:format", {
            params: { id: Identifier, format },
            query: feedQuery,
            success: [...representations, Schema.Void.pipe(HttpApiSchema.status(304))],
            error: Errors,
          }).annotate(OpenApi.Override, feedSecurity),
          HttpApiEndpoint.get("defaultFeed", "/f/:id", {
            params: { id: Identifier },
            query: feedQuery,
            success: Schema.Void.pipe(HttpApiSchema.status(302)),
            error: Errors,
          }).annotate(OpenApi.Override, feedSecurity),
        )
        .middleware(FeedAccess),
      HttpApiGroup.make("system", { topLevel: true }).add(
        HttpApiEndpoint.get("health", "/health", {
          success: Schema.Struct({ status: Schema.Literal("ok") }),
        }),
      ),
    )
    .middleware(Validation)
    .annotate(OpenApi.Transform, (spec) =>
      simplifySchema(
        Schema.decodeSync(JsonObject)({
          ...spec,
          components: {
            ...Schema.decodeSync(JsonObject)(spec.components),
            securitySchemes: auth?.security ?? {},
          },
        }),
      ),
    )
}

export const Api = createContract()
