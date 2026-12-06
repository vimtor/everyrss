import { Effect } from "effect"
import type { EveryRssError } from "../errors.ts"
import { feedStepPlugin, stepPlugin } from "../plugin-core.ts"
import type { StepOptions } from "../plugin-core.ts"
import type { Item, Source } from "../schema.ts"

/** Keep the items an Effect predicate succeeds with true for. */
export const filter = (
  predicate: (item: Item, source: Source) => Effect.Effect<boolean, EveryRssError>,
  options: StepOptions = {},
) =>
  stepPlugin("filter", options, (item, source) =>
    predicate(item, source).pipe(Effect.map((keep) => (keep ? item : null))),
  )

/** Replace each item with what an Effect succeeds with, or drop it with null. */
export const transform = (
  callback: (item: Item, source: Source) => Effect.Effect<Item | null, EveryRssError>,
  options: StepOptions = {},
) => stepPlugin("transform", options, (item, source) => callback(item, source))

/** Replace a whole feed's items at once, such as to dedupe, reorder or cap them. */
export const transformFeed = (
  callback: (
    items: readonly Item[],
    sources: readonly Source[],
  ) => Effect.Effect<readonly Item[], EveryRssError>,
  options: { readonly id?: string } = {},
) => feedStepPlugin(options, (items, sources) => callback(items, sources))

export {
  definePlugin,
  defineFeed,
  type FeedDefinition,
  type FeedStep,
  type Fetched,
  type Format,
  type Plugin,
  type PluginContext,
  type Provider,
  type Resolved,
  type Step,
  type StepOptions,
} from "../plugin-core.ts"
export {
  InvalidInput,
  NotFound,
  RateLimited,
  Unavailable,
  UpstreamError,
  retryAfter,
  type EveryRssError,
} from "../errors.ts"
export type { Http, HttpReply } from "../http.ts"
export { Item, Source } from "../schema.ts"
export type { Feed, StoredSource } from "../schema.ts"
