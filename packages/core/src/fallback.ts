import { Schema } from "effect"
import { InvalidInput } from "./errors.ts"
import { definePlugin } from "./plugin.ts"
import type { Plugin, SourceProvider } from "./plugin.ts"

const Options = Schema.Struct({
  retryCount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))),
  retryDelay: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
  ),
})
export type FallbackOptions = typeof Options.Type

export type RetrievalPlugin = Pick<Plugin, "id" | "version"> & {
  readonly sources: readonly SourceProvider[]
  readonly transforms?: never
  readonly feedTransforms?: never
  readonly feeds?: never
  readonly renderers?: never
}

/** Compose retrieval implementations for one canonical provider, in priority order. */
export function fallback(plugins: readonly RetrievalPlugin[], options: FallbackOptions = {}) {
  const parsed = Schema.decodeSync(Options)(options)
  const providers = plugins.map((plugin) => {
    if (
      plugin.sources.length !== 1 ||
      plugin.transforms ||
      plugin.feedTransforms ||
      plugin.feeds ||
      plugin.renderers
    ) {
      throw new InvalidInput({
        message: "fallback() accepts plugins providing exactly one source provider",
      })
    }
    return plugin.sources[0]!
  })
  const first = providers[0]
  if (!first || providers.some((provider) => provider.id !== first.id)) {
    throw new InvalidInput({ message: "Fallback backends must share one canonical provider" })
  }
  return definePlugin({
    id: `fallback:${first.id}`,
    version: JSON.stringify(plugins.map((plugin) => [plugin.id, plugin.version])),
    sources: [
      {
        id: first.id,
        revision: JSON.stringify(providers.map((provider) => provider.revision)),
        backends: plugins.flatMap((plugin) =>
          plugin.sources[0]!.backends.map((backend) => ({
            ...backend,
            revision: `${plugin.version}:${plugin.sources[0]!.revision}:${backend.revision}`,
          })),
        ),
        retryCount: parsed.retryCount ?? 0,
        retryDelay: parsed.retryDelay ?? 100,
      },
    ],
  })
}
