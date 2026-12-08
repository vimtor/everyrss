import { Effect } from "effect"
import { fromPromise } from "./async.ts"
import type { HttpReply } from "./http.ts"
import { feedStepPlugin, stepPlugin } from "./plugin-core.ts"
import type {
  FeedDefinition,
  Fetched,
  Format,
  Plugin,
  PluginContext as EffectContext,
  Provider as EffectProvider,
  Resolved,
  Step as EffectStep,
  StepOptions,
} from "./plugin-core.ts"
import type { Item, Source, StoredSource } from "./schema.ts"

/** What providers and steps get: the engine's HTTP client and clock. */
export interface PluginContext {
  /** GETs a URL through the engine's HTTP client, which tests can replace. */
  readonly get: (url: string, headers?: Readonly<Record<string, string>>) => Promise<HttpReply>
  readonly now: () => number
}

type MaybePromise<A> = A | Promise<A>

/** Where content comes from. Its `id` is also the first path segment of its feeds. */
export interface Provider {
  readonly id: string
  /** Human name for feed descriptions, such as `YouTube`. */
  readonly name?: string
  /** Items kept per source, newest first, so feeds outlive short upstream windows. */
  readonly retain?: number
  matches(url: URL): boolean
  /** The path reference for a URL when it's known without network access. */
  ref(url: URL): string | undefined
  /** The URL a path reference stands for. */
  url(ref: string): URL | undefined
  /** Finds the source a URL points to. Throw an everyrss error, such as `NotFound`, to choose the status. */
  resolve(url: URL, context: PluginContext): Promise<Resolved>
  /** Gets the latest items. `source.items` and `source.validators` are what the last refresh kept. */
  fetch(source: StoredSource, context: PluginContext): Promise<Fetched>
}

/** Runs on every item after a refresh. Return null to drop the item. */
export interface Step {
  readonly id: string
  readonly version?: string
  readonly freshFor?: number
  /** Whether to save a versioned step's result; unsaved ones run again on the next refresh. */
  save?(result: Item | null, item: Item): boolean
  appliesTo?(source: Source): boolean
  apply(item: Item, source: Source, context: PluginContext): MaybePromise<Item | null>
}

/** Runs on a whole feed's items at once, after the item steps. */
export interface FeedStep {
  readonly id: string
  apply(
    items: readonly Item[],
    sources: readonly Source[],
    context: PluginContext,
  ): MaybePromise<readonly Item[]>
}

export interface PluginDefinition {
  readonly id: string
  readonly providers?: readonly Provider[]
  readonly steps?: readonly Step[]
  readonly feedSteps?: readonly FeedStep[]
  readonly formats?: readonly Format[]
  readonly feeds?: readonly FeedDefinition[]
}

const promiseContext = (context: EffectContext): PluginContext => ({
  get: (url, headers) => Effect.runPromise(context.http.get(url, headers)),
  now: () => Effect.runSync(context.now),
})

const call = fromPromise

/** What a failed callback's error names: its step's id, or the function that made it. */
const named = (made: string, id: string | undefined) => (id === undefined ? made : `Step ${id}`)

const provider = (definition: Provider): EffectProvider => ({
  ...definition,
  resolve: (url, context) =>
    call(`Finding ${url.href}`, () => definition.resolve(url, promiseContext(context))),
  fetch: (source, context) =>
    call(`Fetching ${source.id}`, () => definition.fetch(source, promiseContext(context))),
})

const step = (definition: Step): EffectStep => ({
  ...definition,
  apply: (item, source, context) =>
    call(`Step ${definition.id}`, () => definition.apply(item, source, promiseContext(context))),
})

/** A plugin from plain async functions: providers, steps, formats and custom feeds. */
export function definePlugin(definition: PluginDefinition): Plugin {
  return {
    id: definition.id,
    providers: (definition.providers ?? []).map(provider),
    steps: (definition.steps ?? []).map(step),
    feedSteps: (definition.feedSteps ?? []).map((feedStep) => ({
      id: feedStep.id,
      apply: (items, sources, context) =>
        call(`Step ${feedStep.id}`, () => feedStep.apply(items, sources, promiseContext(context))),
    })),
    formats: definition.formats ?? [],
    feeds: definition.feeds ?? [],
  }
}

/** Keep the items a callback returns true for. */
export const filter = (
  predicate: (item: Item, source: Source) => MaybePromise<boolean>,
  options: StepOptions = {},
) =>
  stepPlugin("filter", options, (item, source) =>
    call(named("Filter.items()", options.id), () => predicate(item, source)).pipe(
      Effect.map((keep) => (keep ? item : null)),
    ),
  )

/** Replace each item with what a callback returns, or drop it by returning null. */
export const transform = (
  callback: (item: Item, source: Source) => MaybePromise<Item | null>,
  options: StepOptions = {},
) =>
  stepPlugin("transform", options, (item, source) =>
    call(named("Transform.items()", options.id), () => callback(item, source)),
  )

/**
 * Replace a whole feed's items at once, such as to reorder or cap them. It runs after the item
 * steps; `context` has the engine's HTTP client and clock.
 */
export const transformFeed = (
  callback: (
    items: readonly Item[],
    sources: readonly Source[],
    context: PluginContext,
  ) => MaybePromise<readonly Item[]>,
  options: { readonly id?: string } = {},
) =>
  feedStepPlugin(options, (items, sources, context) =>
    call(named("Transform.feed()", options.id), () =>
      callback(items, sources, promiseContext(context)),
    ),
  )
