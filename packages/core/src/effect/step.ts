import { definePlugin } from "../plugin-core.ts"
import type { Step } from "../plugin-core.ts"

/** A plugin with one step that runs on every item. */
export const define = (step: Step) => definePlugin({ id: step.id, steps: [step] })

export type { FeedStep, Step, StepOptions as Options } from "../plugin-core.ts"
