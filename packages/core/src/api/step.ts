import { definePlugin } from "../promise-plugin.ts"
import type { Step } from "../promise-plugin.ts"

/** A plugin with one step that runs on every item, written as an async function. */
export const define = (step: Step) => definePlugin({ id: step.id, steps: [step] })

export type { FeedStep, Step } from "../promise-plugin.ts"
export type { StepOptions as Options } from "../plugin-core.ts"
