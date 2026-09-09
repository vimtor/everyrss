import { Clock, Effect, Layer, ManagedRuntime } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { OpenApi } from "effect/unstable/httpapi"
import { Crypto, Engine, engineLayer, Http, registry } from "@feedbrew/core"
import type {
  AuthAdapter,
  CreateUrl,
  Plugin,
  Policy,
  Principal,
  RenderInput,
  StorageAdapter,
} from "@feedbrew/core"
import { createContract, httpLayer } from "@feedbrew/api"
import { sources } from "@feedbrew/plugin/sources"

export interface FeedBrewOptions {
  readonly storage: StorageAdapter
  readonly auth: AuthAdapter
  readonly plugins: readonly Plugin[]
  readonly policy?: Policy
  readonly http?: Layer.Layer<Http>
  readonly crypto?: Layer.Layer<Crypto>
  readonly clock?: Clock.Clock
}

export function createFeedBrew(options: FeedBrewOptions) {
  const plugins = options.plugins.some((plugin) => plugin.id === "sources")
    ? options.plugins
    : [...options.plugins, sources()]
  const catalog = registry(plugins)
  const services = Layer.mergeAll(
    options.storage,
    options.http ?? Http.layer,
    options.crypto ?? Crypto.layer,
    options.clock ? Layer.succeed(Clock.Clock, options.clock) : Layer.empty,
  )
  const layer = engineLayer(catalog, options.policy).pipe(Layer.provideMerge(services))
  const memoMap = Layer.makeMemoMapUnsafe()
  const runtime = ManagedRuntime.make(layer, { memoMap })
  const web = HttpRouter.toWebHandler(httpLayer(catalog, options.auth).pipe(Layer.provide(layer)), {
    memoMap,
    disableLogger: true,
  })
  const run = <A>(
    operation: (
      engine: Engine["Service"],
    ) => Effect.Effect<A, import("@feedbrew/core").FeedBrewError>,
  ) => runtime.runPromise(Effect.flatMap(Engine, operation))

  return {
    handler: async (request: Request) => {
      const response = await web.handler(request)
      if (response.status === 401 && options.auth.challenge !== undefined)
        response.headers.set("www-authenticate", options.auth.challenge)
      if (response.status === 503) response.headers.set("retry-after", "5")
      if (
        new URL(request.url).pathname.startsWith("/api/") ||
        response.status === 401 ||
        response.status === 403
      )
        response.headers.set("cache-control", "no-store")
      return response
    },
    api: {
      createUrl: (principal: Principal, input: CreateUrl) =>
        run((engine) => engine.createUrl(principal, input)),
      listUrls: (principal: Principal) => run((engine) => engine.listUrls(principal)),
      getUrl: (principal: Principal, id: string) => run((engine) => engine.getUrl(principal, id)),
      deleteUrl: (principal: Principal, id: string) =>
        run((engine) => engine.deleteUrl(principal, id)),
      listFeeds: (principal: Principal, sourceIds?: readonly string[]) =>
        run((engine) => engine.listFeeds(principal, sourceIds)),
      render: (principal: Principal, input: RenderInput) =>
        run((engine) => engine.render(principal, input)),
      getFeed: (principal: Principal, id: string, sourceIds?: readonly string[]) =>
        run((engine) => engine.getFeed(principal, id, sourceIds)),
    },
    openapi: OpenApi.fromApi(createContract(catalog.renderers, options.auth)),
    layer,
    dispose: async () => {
      await web.dispose()
      await runtime.dispose()
    },
  }
}

export type FeedBrew = ReturnType<typeof createFeedBrew>
export { definePlugin, transform, filter } from "@feedbrew/core"
export type {
  Plugin,
  Principal,
  Source,
  Item,
  FetchedItem,
  CreateUrl,
  UrlInfo,
  TransformOptions,
  TransformContext,
} from "@feedbrew/core"
