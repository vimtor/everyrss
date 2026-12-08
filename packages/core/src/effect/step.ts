import { definePlugin } from "../plugin-core.ts"
import type { FeedStep, Step } from "../plugin-core.ts"

/** A plugin with one step that runs on every item. */
export const define = (step: Step) => definePlugin({ id: step.id, steps: [step] })

/** A plugin with one step that runs on a whole feed's items at once. */
export const defineFeed = (step: FeedStep) => definePlugin({ id: step.id, feedSteps: [step] })

export type { FeedStep, Step, StepOptions as Options } from "../plugin-core.ts"
