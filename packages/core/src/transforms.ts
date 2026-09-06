import { Effect, Schema } from "effect"
import { UpstreamError } from "./errors.ts"
import { Item } from "./schema.ts"
import type { Source } from "./schema.ts"
import type { PluginContext } from "./plugin.ts"
import { definePlugin } from "./plugin.ts"

export interface TransformContext extends PluginContext {
  readonly signal: AbortSignal
}

export interface TransformOptions {
  readonly id?: string
  /** Required for persistent memoization; change when captured configuration changes. */
  readonly revision?: string
  readonly freshFor?: number
  readonly matches?: (source: Source) => boolean
}

export type ItemCallback<A> = (
  item: Item,
  source: Source,
  context: TransformContext,
) => A | Promise<A>

export function transform(callback: ItemCallback<Item>, options: TransformOptions = {}) {
  return definePlugin({
    id: options.id,
    version: options.revision ?? "unversioned",
    transforms: [
      {
        id: "transform",
        revision: options.revision ?? "unversioned",
        cache: options.revision !== undefined,
        freshFor: options.freshFor ?? 365 * 86_400_000,
        matches: options.matches ?? (() => true),
        apply: (item, source, context) =>
          Effect.tryPromise({
            try: (signal) => Promise.resolve(callback(item, source, { ...context, signal })),
            catch: () =>
              new UpstreamError({ message: `Transformation ${options.id ?? "callback"} failed` }),
          }).pipe(
            Effect.flatMap(Schema.decodeEffect(Item)),
            Effect.mapError(
              () =>
                new UpstreamError({
                  message: `Transformation ${options.id ?? "callback"} failed or returned an invalid item`,
                }),
            ),
          ),
      },
    ],
  })
}

export function filter(predicate: ItemCallback<boolean>, options: TransformOptions = {}) {
  const plugin = transform((item) => item, options)
  return definePlugin({
    ...plugin,
    transforms: [
      {
        ...plugin.transforms[0]!,
        id: "filter",
        apply: (item, source, context) =>
          Effect.tryPromise({
            try: (signal) => Promise.resolve(predicate(item, source, { ...context, signal })),
            catch: () =>
              new UpstreamError({ message: `Filter ${options.id ?? "callback"} failed` }),
          }).pipe(
            Effect.flatMap(Schema.decodeEffect(Schema.Boolean)),
            Effect.map((keep) => (keep ? item : null)),
            Effect.mapError(
              () =>
                new UpstreamError({
                  message: `Filter ${options.id ?? "callback"} failed or returned an invalid predicate`,
                }),
            ),
          ),
      },
    ],
  })
}
