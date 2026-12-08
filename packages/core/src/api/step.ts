import { definePlugin } from "../promise-plugin.ts"
import type { FeedStep, Step } from "../promise-plugin.ts"

/** A plugin with one step that runs on every item, written as an async function. */
export const define = (step: Step) => definePlugin({ id: step.id, steps: [step] })

/** A plugin with one step that runs on a whole feed's items at once. */
export const defineFeed = (step: FeedStep) => definePlugin({ id: step.id, feedSteps: [step] })

export { chapters, type ChaptersOptions } from "../chapters.ts"
export { dedupe, type DedupeOptions } from "../dedupe.ts"
export { language, type LanguageOptions } from "../language.ts"
export { filter, transform, transformFeed } from "../promise-plugin.ts"
export { durationStep as duration } from "../plugin-core.ts"
export type { FeedStep, Step } from "../promise-plugin.ts"
export type { DurationOptions, StepOptions as Options } from "../plugin-core.ts"
