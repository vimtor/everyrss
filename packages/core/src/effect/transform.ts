import type { Effect } from "effect"
import type { EveryRssError } from "../errors.ts"
import { feedStepPlugin, stepPlugin } from "../plugin-core.ts"
import type { StepOptions } from "../plugin-core.ts"
import type { Item, Source } from "../schema.ts"

/** Replace each item with what an Effect succeeds with, or drop it with null. */
export const items = (
  callback: (item: Item, source: Source) => Effect.Effect<Item | null, EveryRssError>,
  options: StepOptions = {},
) => stepPlugin("transform", options, (item, source) => callback(item, source))

/** Replace a whole feed's items at once, such as to reorder or cap them. */
export const feed = (
  callback: (
    items: readonly Item[],
    sources: readonly Source[],
  ) => Effect.Effect<readonly Item[], EveryRssError>,
  options: { readonly id?: string } = {},
) => feedStepPlugin(options, (items, sources) => callback(items, sources))

export { chapters, type ChaptersOptions } from "../chapters.ts"
