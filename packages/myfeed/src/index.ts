import { Clock, Effect, Layer, ManagedRuntime } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { OpenApi } from "effect/unstable/httpapi"
import { Crypto, Engine, engineLayer, Http, registry } from "@myfeed/core"
import type {
  AuthAdapter,
  CreateUrl,
  Plugin,
  Policy,
  Principal,
  RenderInput,
  StorageAdapter,
} from "@myfeed/core"
import { createContract, httpLayer } from "@myfeed/api"
import { sourceFeeds } from "@myfeed/plugin/source-feeds"

export interface MyFeedOptions {
  readonly storage: StorageAdapter
  readonly auth: AuthAdapter
  readonly plugins: readonly Plugin[]
  readonly policy?: Policy
  readonly http?: Layer.Layer<Http>
  readonly crypto?: Layer.Layer<Crypto>
  readonly clock?: Clock.Clock
}

export function createMyFeed(options: MyFeedOptions) {
  const plugins = options.plugins.some((plugin) => plugin.id === "source-feeds")
    ? options.plugins
    : [...options.plugins, sourceFeeds()]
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
    operation: (engine: Engine["Service"]) => Effect.Effect<A, import("@myfeed/core").MyFeedError>,
  ) => runtime.runPromise(Effect.flatMap(Engine, operation))

  return {
    handler: async (request: Request) => {
      const response = await web.handler(request)
      if (response.status === 401)
        response.headers.set("www-authenticate", 'Basic realm="myfeed", charset="UTF-8"')
      if (response.status === 503) response.headers.set("retry-after", "5")
      if (new URL(request.url).pathname.startsWith("/api/"))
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
      render: (principal: Principal, input: RenderInput) =>
        run((engine) => engine.render(principal, input)),
      getFeed: (principal: Principal, id: string, sourceIds?: readonly string[]) =>
        run((engine) => engine.getFeed(principal, id, sourceIds)),
      createReadToken: (principal: Principal, feedId: string) =>
        run((engine) => engine.createToken(principal, feedId)),
      revokeReadToken: (principal: Principal, id: string) =>
        run((engine) => engine.deleteToken(principal, id)),
    },
    openapi: OpenApi.fromApi(createContract(catalog.renderers)),
    layer,
    dispose: async () => {
      await web.dispose()
      await runtime.dispose()
    },
  }
}

export type MyFeed = ReturnType<typeof createMyFeed>
export { definePlugin, fallback, transform, filter } from "@myfeed/core"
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
  FallbackOptions,
} from "@myfeed/core"
