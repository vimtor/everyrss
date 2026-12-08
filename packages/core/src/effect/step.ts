import { Effect } from "effect"
import type { EveryRssError } from "../errors.ts"
import { definePlugin, durationStep, feedStepPlugin, stepPlugin } from "../plugin-core.ts"
import type { FeedStep, Step, StepOptions } from "../plugin-core.ts"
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

/** Keeps items whose duration is between `min` and `max`; unknown durations are kept. */
export const duration = durationStep

/** A plugin with one step that runs on every item. */
export const define = (step: Step) => definePlugin({ id: step.id, steps: [step] })

/** A plugin with one step that runs on a whole feed's items at once. */
export const defineFeed = (step: FeedStep) => definePlugin({ id: step.id, feedSteps: [step] })

export { chapters, type ChaptersOptions } from "../chapters.ts"
export { dedupe, type DedupeOptions } from "../dedupe.ts"
export { language, type LanguageOptions } from "../language.ts"
export type { DurationOptions, FeedStep, Step, StepOptions as Options } from "../plugin-core.ts"
