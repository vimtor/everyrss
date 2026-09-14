import type { Effect, Schema } from "effect"
import { InvalidInput } from "./errors.ts"
import type { FeedBrewError } from "./errors.ts"
import type { FeedDocument, FeedImage, FetchedItem, Item, Source } from "./schema.ts"
import type { Http } from "./services.ts"

export interface PluginContext {
  readonly http: Http["Service"]
  readonly now: Effect.Effect<number>
}

export interface ResolvedSource {
  readonly upstreamKey: string
  readonly url: string
  readonly name: string
}

export interface FetchState {
  readonly etag: string | undefined
  readonly lastModified: string | undefined
  /** Retained canonical items, including content collected by another backend. */
  readonly items?: readonly Item[]
}

export interface SourceResult {
  readonly items: readonly FetchedItem[] | null
  /** Upstream keys confirmed unavailable by this successful refresh. */
  readonly removed?: readonly string[]
  /** Source artwork, published with content. Omit on 304 to retain it; null clears it. */
  readonly image?: typeof FeedImage.Type | null
  readonly freshFor: number
  readonly etag: string | undefined
  readonly lastModified: string | undefined
}

export interface SourceBackend {
  readonly id: string
  readonly revision: string
  readonly matches: (url: URL) => boolean
  readonly resolve: (
    url: URL,
    context: PluginContext,
  ) => Effect.Effect<ResolvedSource, FeedBrewError>
  readonly fetch: (
    source: Source,
    state: FetchState,
    context: PluginContext,
  ) => Effect.Effect<SourceResult, FeedBrewError>
}

/** Backends within a provider share canonical source and item identities. */
export interface SourceProvider {
  readonly id: string
  readonly revision: string
  readonly backends: readonly SourceBackend[]
  readonly retryCount?: number
  readonly retryDelay?: number
}

export interface ItemTransform {
  readonly id: string
  readonly revision: string
  readonly freshFor?: number
  readonly cache?: boolean
  readonly matches: (source: Source) => boolean
  readonly apply: (
    item: Item,
    source: Source,
    context: PluginContext,
  ) => Effect.Effect<Item | null, FeedBrewError>
}

export interface FeedTransform {
  readonly id: string
  readonly revision: string
  readonly freshFor?: number
  readonly apply: (
    document: FeedDocument,
    context: PluginContext,
  ) => Effect.Effect<FeedDocument, FeedBrewError>
}

export interface FeedDefinition {
  readonly id: string
  readonly revision: string
  readonly title: string
  readonly description: string
  readonly link: string
  readonly image?: typeof FeedImage.Type
  readonly sourceIds: readonly string[]
  readonly visibility?: "public" | "private"
}

export interface FeedProvider {
  readonly id: string
  readonly resolve: (id: string, sources: readonly Source[]) => FeedDefinition | undefined
  readonly list: (sources: readonly Source[]) => readonly FeedDefinition[]
}

export interface Renderer {
  readonly id: string
  readonly revision: string
  readonly contentType: string
  /** JSON response schema for API documentation and typed clients. */
  readonly schema?: Schema.Codec<unknown>
  readonly render: (
    document: FeedDocument,
    selfUrl: string,
  ) => string | Effect.Effect<string, FeedBrewError>
}

export interface Plugin {
  readonly id?: string | undefined
  readonly version: string
  readonly sources?: readonly SourceProvider[]
  readonly transforms?: readonly ItemTransform[]
  readonly feedTransforms?: readonly FeedTransform[]
  readonly feeds?: readonly FeedProvider[]
  readonly renderers?: readonly Renderer[]
}

export const definePlugin = <const P extends Plugin>(plugin: P): P => plugin

export function registry(plugins: readonly Plugin[]) {
  const installed = plugins.map((plugin, index) => ({
    ...plugin,
    id: plugin.id ?? `plugin-${index}`,
  }))
  const sources = installed.flatMap((plugin) =>
    (plugin.sources ?? []).map((source) => ({
      ...source,
      revision: JSON.stringify([
        plugin.version,
        source.revision,
        source.backends.map((backend) => [backend.id, backend.revision]),
        source.retryCount ?? 0,
        source.retryDelay ?? 100,
      ]),
      backends: source.backends.map((backend) => ({
        ...backend,
        revision: `${plugin.version}:${source.revision}:${backend.revision}`,
      })),
    })),
  )
  const transforms = installed.flatMap((plugin) =>
    (plugin.transforms ?? []).map((step) => ({
      ...step,
      id: `${plugin.id}:${step.id}`,
      revision: `${plugin.version}:${step.revision}`,
    })),
  )
  const feedTransforms = installed.flatMap((plugin) =>
    (plugin.feedTransforms ?? []).map((step) => ({
      ...step,
      id: `${plugin.id}:${step.id}`,
      revision: `${plugin.version}:${step.revision}`,
    })),
  )
  const feeds = installed.flatMap((plugin) => plugin.feeds ?? [])
  const renderers = installed.flatMap((plugin) => plugin.renderers ?? [])
  for (const source of sources) {
    if (source.backends.length === 0)
      throw new InvalidInput({ message: `Provider ${source.id} has no retrieval backends` })
    if (new Set(source.backends.map((backend) => backend.id)).size !== source.backends.length)
      throw new InvalidInput({ message: `Duplicate backend in provider ${source.id}` })
  }
  for (const group of [installed, sources, transforms, feedTransforms, feeds, renderers]) {
    const ids = new Set<string>()
    for (const entry of group) {
      if (ids.has(entry.id))
        throw new InvalidInput({ message: `Duplicate registration: ${entry.id}` })
      ids.add(entry.id)
    }
  }
  if (renderers.length === 0)
    throw new InvalidInput({ message: "Install a renderer plugin, for example rss()" })
  return {
    sources,
    transforms,
    feedTransforms,
    feeds,
    renderers,
    versions: [
      ...installed.map((p) => [p.id, p.version]),
      ...sources.map((s) => [s.id, s.revision]),
    ],
  }
}

export type Registry = ReturnType<typeof registry>
