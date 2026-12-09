import { Effect } from "effect"
import { InvalidInput, RateLimited, UpstreamError } from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import type { Plugin, PluginContext, Provider } from "./plugin-core.ts"

export interface BackendOptions {
  /** Times to retry the whole chain after every backend failed, 0 to 3. Default: 0. */
  readonly retryCount?: number
  /** Milliseconds before the first retry, doubling after each. Default: 100. */
  readonly retryDelay?: number
  /** Milliseconds one backend gets per attempt. Default: 8000. */
  readonly timeout?: number
  /** Milliseconds for the whole chain, retries included. Default: 20000. */
  readonly budget?: number
}

/** Providers made by `fallback()` or `split()`, which wait out their own backends' rate limits. */
const chains = new WeakSet<Provider>()

/** Errors another backend might not have. Missing channels and bad input stop the chain. */
const retryable = (error: EveryRssError) =>
  error._tag === "UpstreamError" || error._tag === "Unavailable" || error._tag === "RateLimited"

function backends(name: string, plugins: readonly Plugin[]) {
  const providers = plugins.map((plugin) => {
    const only = plugin.providers?.[0]
    if (
      !only ||
      plugin.providers?.length !== 1 ||
      plugin.steps?.length ||
      plugin.feedSteps?.length ||
      plugin.formats?.length ||
      plugin.feeds?.length
    )
      throw new InvalidInput({ message: `${name}() takes plugins that each add one provider` })
    return only
  })
  const first = providers[0]
  if (!first) throw new InvalidInput({ message: `${name}() needs at least one backend` })
  if (providers.some((provider) => provider.id !== first.id))
    throw new InvalidInput({ message: `${name}() backends must share one provider id` })
  return { first, providers }
}

/**
 * One provider made of several backends for the same source, such as YouTube's feeds and its API.
 * `order` picks the order to try them in for each request.
 */
function compose(
  name: string,
  plugins: readonly Plugin[],
  options: BackendOptions,
  order: (providers: readonly Provider[]) => readonly Provider[],
): Plugin {
  const { first, providers } = backends(name, plugins)
  const retryCount = Math.max(0, Math.min(3, options.retryCount ?? 0))
  const retryDelay = options.retryDelay ?? 100
  const timeout = options.timeout ?? 8_000
  const budget = options.budget ?? 20_000
  // Backends that said they're rate limited are skipped until they asked us to come back. A chain
  // inside this one isn't: it's limited only by its last backend, and skips its own.
  const coolingUntil = new Map<Provider, number>()

  const attempt = <A>(
    context: PluginContext,
    candidates: readonly Provider[],
    run: (provider: Provider) => Effect.Effect<A, EveryRssError>,
  ) =>
    Effect.gen(function* () {
      let last: EveryRssError = new UpstreamError({
        message: `No ${first.id} backend could answer`,
      })
      // Whether every backend asked us to wait, and when the first is back: then the chain
      // answers that it's rate limited too.
      let limited = false
      let failed = false
      let soonest = Infinity
      for (let round = 0; round <= retryCount; round++) {
        if (round > 0) yield* Effect.sleep(retryDelay * 2 ** (round - 1))
        for (const provider of order(candidates)) {
          const now = yield* context.now
          const until = coolingUntil.get(provider) ?? 0
          if (until > now) {
            limited = true
            soonest = Math.min(soonest, until - now)
            continue
          }
          const result = yield* run(provider).pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(new UpstreamError({ message: `${provider.id} took too long` })),
            }),
            Effect.result,
          )
          if (result._tag === "Success") return result.success
          const error = result.failure
          if (error._tag === "RateLimited") {
            if (!chains.has(provider)) coolingUntil.set(provider, now + error.retryAfter)
            limited = true
            soonest = Math.min(soonest, error.retryAfter)
          } else failed = true
          if (!retryable(error)) return yield* error
          last = error
        }
      }
      if (limited && !failed)
        return yield* new RateLimited({
          message:
            last._tag === "RateLimited"
              ? last.message
              : `Every ${first.id} backend is rate limited`,
          retryAfter: soonest,
        })
      return yield* last
    }).pipe(
      Effect.timeoutOrElse({
        duration: budget,
        orElse: () =>
          Effect.fail(new UpstreamError({ message: `Every ${first.id} backend took too long` })),
      }),
    )

  const composed: Provider = {
    id: first.id,
    retain: Math.max(...providers.map((entry) => entry.retain ?? 100)),
    matches: (url) => providers.some((entry) => entry.matches(url)),
    ref: (url) => {
      for (const entry of providers) {
        const ref = entry.matches(url) ? entry.ref(url) : undefined
        if (ref !== undefined) return ref
      }
      return undefined
    },
    url: (ref) => {
      for (const entry of providers) {
        const url = entry.url(ref)
        if (url) return url
      }
      return undefined
    },
    resolve: (url, context) =>
      attempt(
        context,
        providers.filter((entry) => entry.matches(url)),
        (entry) => entry.resolve(url, context),
      ),
    fetch: (source, context) =>
      attempt(context, providers, (entry) => entry.fetch(source, context)),
  }
  const provider = first.name === undefined ? composed : { ...composed, name: first.name }
  chains.add(provider)
  return { id: `${name}:${plugins.map((plugin) => plugin.id).join("+")}`, providers: [provider] }
}

/**
 * Tries each backend in order, moving on when one is down, rate limited or failing upstream.
 * Takes plugins that each add one provider with the same id, including other `fallback()` or
 * `split()` plugins, and returns one such plugin.
 */
export const fallback = (plugins: readonly Plugin[], options: BackendOptions = {}): Plugin =>
  compose("fallback", plugins, options, (providers) => providers)

/**
 * Spreads requests across backends, such as several API keys, starting each request with the
 * next one and moving on like `fallback()` when one fails. Composes with `fallback()`.
 */
export const split = (plugins: readonly Plugin[], options: BackendOptions = {}): Plugin => {
  let next = 0
  return compose("split", plugins, options, (providers) => {
    const start = next++ % Math.max(1, providers.length)
    return [...providers.slice(start), ...providers.slice(0, start)]
  })
}
