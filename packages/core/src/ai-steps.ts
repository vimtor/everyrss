import {
  Experimental_DecisionRefusalError,
  Output,
  experimental_decide,
  generateText,
  jsonSchema,
} from "ai"
import type { Experimental_DecisionModel, Experimental_DecisionQuestion, LanguageModel } from "ai"
import { Effect, Schema } from "effect"
import { InvalidInput } from "./errors.ts"
import { definePlugin } from "./plugin-core.ts"
import type { Plugin, Step } from "./plugin-core.ts"
import type { Item, Source } from "./schema.ts"
import { splitTranscript } from "./youtube-transcripts.ts"

/** A decision model, such as `openai.decisionModel("gpt-6-luna")`. */
export type DecisionModel = Exclude<Experimental_DecisionModel, string>

/** A language model, or a model ID string the AI SDK resolves, such as through AI Gateway. */
export type { LanguageModel }

// Items per model call, and model calls at once.
const defaultBatch = 20
const concurrency = 4
// Characters of an item's text the model sees.
const descriptionLength = 1_500
const transcriptLength = 2_000

class AIFailed extends Schema.TaggedError<AIFailed>()("AIFailed", { cause: Schema.Unknown }) {}

class AIRefused extends Schema.TaggedError<AIRefused>()("AIRefused", {
  questions: Schema.Array(Schema.String),
  cause: Schema.Unknown,
}) {}

const isDecisionModel = (model: LanguageModel | DecisionModel): model is DecisionModel =>
  typeof model === "object" &&
  "supportedQuestionTypes" in model &&
  ("doDecide" in model || "doEvaluate" in model)

const modelName = (model: LanguageModel | DecisionModel) =>
  typeof model === "string" ? model : `${model.provider}:${model.modelId}`

/** A short stable hash (cyrb53), so saved answers belong to one model and one prompt. */
function hash(text: string) {
  let first = 0xdeadbeef
  let second = 0x41c6ce57
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    first = Math.imul(first ^ code, 2654435761)
    second = Math.imul(second ^ code, 1597334677)
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507)
  first ^= Math.imul(second ^ (second >>> 13), 3266489909)
  second = Math.imul(second ^ (second >>> 16), 2246822507)
  second ^= Math.imul(first ^ (first >>> 13), 3266489909)
  return (4294967296 * (2097151 & second) + (first >>> 0)).toString(36)
}

const clip = (text: string, length: number) => {
  const trimmed = text.trim()
  return trimmed.length <= length ? trimmed : `${trimmed.slice(0, length).trimEnd()}…`
}

/** What the model reads about an item: its number in the batch and its text, trimmed. */
function itemInput(item: Item, index: number) {
  const { description, transcript } = splitTranscript(item.description)
  return {
    item: index,
    title: item.title,
    ...(item.author === "" ? {} : { author: item.author }),
    ...(description.trim() === "" ? {} : { description: clip(description, descriptionLength) }),
    ...(typeof item.duration === "number" && Number.isFinite(item.duration)
      ? { minutes: Math.round(item.duration / 6_000) / 10 }
      : {}),
    kind: item.kind,
    ...(transcript === undefined || transcript.trim() === ""
      ? {}
      : { transcript: clip(transcript, transcriptLength) }),
  }
}

const itemsInput = (items: readonly Item[]) =>
  items.map((item, index) => itemInput(item, index + 1))

const chunks = <A>(values: readonly A[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  )

type OnError = ((error: unknown) => void) | undefined

const call = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve(run()),
    catch: (cause) =>
      Experimental_DecisionRefusalError.isInstance(cause)
        ? new AIRefused({ questions: cause.questionIds, cause })
        : new AIFailed({ cause }),
  })

/** Tells `onError` about a failed call, and never fails itself. */
const report = (onError: OnError, error: unknown) =>
  onError === undefined
    ? Effect.void
    : Effect.try({ try: () => onError(error), catch: (cause) => new AIFailed({ cause }) }).pipe(
        Effect.ignore,
      )

const Entries = Schema.Struct({ answers: Schema.Array(Schema.Unknown) })
const Results = Schema.Struct({ results: Schema.Array(Schema.Unknown) })
const Answer = Schema.Struct({ item: Schema.Finite, keep: Schema.Boolean })
const Rewrite = Schema.Struct({ item: Schema.Finite, text: Schema.String })

/** Values by item number from a model's list, keeping the ones that read as `entry`. */
function byItem<A extends { readonly item: number }>(
  entries: readonly unknown[],
  entry: Schema.Decoder<A>,
) {
  const found = new Map<number, A>()
  for (const value of entries) {
    const decoded = Schema.decodeUnknownOption(entry)(value)
    if (decoded._tag === "Some" && !found.has(decoded.value.item))
      found.set(decoded.value.item, decoded.value)
  }
  return found
}

const answersSchema = jsonSchema({
  type: "object",
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        properties: { item: { type: "integer" }, keep: { type: "boolean" } },
        required: ["item", "keep"],
        additionalProperties: false,
      },
    },
  },
  required: ["answers"],
  additionalProperties: false,
})

const resultsSchema = jsonSchema({
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: { item: { type: "integer" }, text: { type: "string" } },
        required: ["item", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["results"],
  additionalProperties: false,
})

const filterInstructions = [
  "You choose which items of a feed a reader wants to see.",
  "The reader describes what to keep between <keep> tags.",
  "Answer once for every item, by its number: keep is true only when the item matches the description.",
].join(" ")

const transformInstructions = [
  "You rewrite one field of each item in a feed.",
  "Follow the reader's instructions between <instructions> tags.",
  "Answer once for every item, by its number, with only the new text.",
].join(" ")

/** Whether to keep each item, or undefined when the language model didn't say. */
const askLanguageModel = (model: LanguageModel, keep: string, items: readonly Item[]) =>
  call(() =>
    generateText({
      model,
      instructions: filterInstructions,
      prompt: `<keep>\n${keep}\n</keep>\n\n<items>\n${JSON.stringify(itemsInput(items))}\n</items>`,
      output: Output.object({ schema: answersSchema, name: "answers" }),
    }),
  ).pipe(
    Effect.map((result) => {
      const decoded = Schema.decodeUnknownOption(Entries)(result.output)
      const answers = byItem(decoded._tag === "Some" ? decoded.value.answers : [], Answer)
      return items.map((_, index) => answers.get(index + 1)?.keep)
    }),
  )

const question = (keep: string, index: number): Experimental_DecisionQuestion => ({
  type: "boolean",
  instructions: `Does feed item ${index} in the state match this description?\n<keep>\n${keep}\n</keep>`,
})

/**
 * Whether to keep each item, from the decision model's probability. A refusal fails the whole
 * call, so the refused items are asked again alone and the rest together; ones still refused
 * stay undecided.
 */
const askDecisionModel = (
  model: DecisionModel,
  keep: string,
  threshold: number,
  items: readonly Item[],
  onError: OnError,
): Effect.Effect<readonly (boolean | undefined)[], AIFailed | AIRefused> => {
  const ids = items.map((_, index) => `item_${index + 1}`)
  return call(() =>
    experimental_decide({
      model,
      state: { items: itemsInput(items) },
      questions: Object.fromEntries(ids.map((id, index) => [id, question(keep, index + 1)])),
    }),
  ).pipe(
    Effect.map((result) =>
      ids.map((id) => {
        const answer = result.answers[id]
        return answer?.type === "boolean" ? answer.probability >= threshold : undefined
      }),
    ),
    Effect.catchTag("AIRefused", (refusal) => {
      if (items.length === 1) return Effect.fail(refusal)
      const named = new Set(refusal.questions)
      // A refusal that names none of the questions could be about any of them.
      const refused = (index: number) =>
        ids.some((id) => named.has(id)) ? named.has(ids[index] ?? "") : true
      const groups = [
        ...items.flatMap((item, index) => (refused(index) ? [[item]] : [])),
        items.filter((_, index) => !refused(index)),
      ].filter((group) => group.length > 0)
      return Effect.forEach(
        groups,
        (group) =>
          askDecisionModel(model, keep, threshold, group, onError).pipe(
            Effect.catchTags({
              AIFailed: (error) => report(onError, error.cause).pipe(Effect.as([])),
              AIRefused: (error) => report(onError, error.cause).pipe(Effect.as([])),
            }),
            Effect.map((answers) => group.map((item, index) => [item, answers[index]] as const)),
          ),
        { concurrency },
      ).pipe(
        Effect.map((answered) => {
          const answers = new Map(answered.flat())
          return items.map((item) => answers.get(item))
        }),
      )
    }),
  )
}

/** Each item's new text, or undefined when the model gave none. */
const rewrite = (
  model: LanguageModel,
  field: AITransformField,
  prompt: string,
  items: readonly Item[],
) =>
  call(() =>
    generateText({
      model,
      instructions: transformInstructions,
      prompt: `<instructions>\n${prompt}\n</instructions>\n\nRewrite each item's ${field}.\n\n<items>\n${JSON.stringify(itemsInput(items))}\n</items>`,
      output: Output.object({ schema: resultsSchema, name: "results" }),
    }),
  ).pipe(
    Effect.map((result) => {
      const decoded = Schema.decodeUnknownOption(Results)(result.output)
      const texts = byItem(decoded._tag === "Some" ? decoded.value.results : [], Rewrite)
      return items.map((_, index) => {
        const text = texts.get(index + 1)?.text.trim()
        return text === undefined || text === "" ? undefined : text
      })
    }),
  )

const batchSize = (batch: number | undefined, name: string) => {
  if (batch === undefined) return defaultBatch
  if (!Number.isInteger(batch) || batch < 1)
    throw new InvalidInput({ message: `${name}() needs a batch of 1 or more items` })
  return batch
}

const text = (value: string, what: string, name: string) => {
  if (typeof value !== "string" || value.trim() === "")
    throw new InvalidInput({ message: `${name}() needs ${what}` })
  return value.trim()
}

/**
 * Runs `ask` on items in batches, at most a few at once. A failed batch is undecided, and never
 * fails the refresh.
 */
const inBatches = <A>(
  items: readonly Item[],
  size: number,
  onError: OnError,
  ask: (batch: readonly Item[]) => Effect.Effect<readonly (A | undefined)[], AIFailed | AIRefused>,
) =>
  Effect.forEach(
    chunks(items, size),
    (batch) =>
      ask(batch).pipe(
        Effect.catchTags({
          AIFailed: (error) => report(onError, error.cause).pipe(Effect.as([])),
          AIRefused: (error) => report(onError, error.cause).pipe(Effect.as([])),
        }),
        Effect.map((answers) => batch.map((_, index) => answers[index])),
      ),
    { concurrency },
  ).pipe(Effect.map((batches) => batches.flat()))

interface SharedOptions {
  /** Items per model call. Default: 20. */
  readonly batch?: number
  /** Only run for some sources. */
  readonly appliesTo?: (source: Source) => boolean
  /** Called with each error from the AI SDK, such as a rejected API key, for logging. */
  readonly onError?: (error: unknown) => void
}

export interface AIFilterOptions extends SharedOptions {
  /** A language model, a model ID string, or a decision model. */
  readonly model: LanguageModel | DecisionModel
  /** The items to keep, in plain words, such as `"videos about cooking, not reactions"`. */
  readonly keep: string
  /**
   * The probability a decision model must give an item for it to be kept, from 0 to 1.
   * Default: 0.5. Language models answer yes or no, so it doesn't apply to them.
   */
  readonly threshold?: number
}

/**
 * Keeps the items an AI model says match `keep`. Each item is asked about once and its answer
 * saved; changing the model, `keep` or `threshold` asks again. Items the model gives no answer
 * for, such as when a call fails, are held back from the feed and asked about on the next
 * refresh, since feed readers keep items they have already shown.
 */
export function filter(options: AIFilterOptions): Plugin {
  const keep = text(options.keep, "a description of the items to keep", "AI.filter")
  const batch = batchSize(options.batch, "AI.filter")
  const { model } = options
  const decision = isDecisionModel(model)
  if (decision && !model.supportedQuestionTypes.includes("boolean"))
    throw new InvalidInput({
      message: `AI.filter() needs a decision model that answers boolean questions, and ${modelName(model)} doesn't`,
    })
  const threshold = options.threshold ?? 0.5
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)
    throw new InvalidInput({ message: "AI.filter() needs a threshold from 0 to 1" })
  const ask = (items: readonly Item[]) =>
    isDecisionModel(model)
      ? askDecisionModel(model, keep, threshold, items, options.onError)
      : askLanguageModel(model, keep, items)
  // Items without an answer: dropped for now, but not saved, so they're asked again.
  const undecided = new WeakSet<Item>()
  const applyAll: NonNullable<Step["applyAll"]> = (items) =>
    inBatches(items, batch, options.onError, ask).pipe(
      Effect.map((answers) =>
        items.map((item, index) => {
          const answer = answers[index]
          if (answer === undefined) undecided.add(item)
          return answer === true ? item : null
        }),
      ),
    )
  const step: Step = {
    id: "filter",
    version: "1",
    save: (result, item) => result !== null || !undecided.has(item),
    apply: (item, source, context) =>
      applyAll([item], source, context).pipe(Effect.map((results) => results[0] ?? null)),
    applyAll,
    // A kept item's latest version, so its saved answer doesn't freeze the rest of it.
    merge: (item) => item,
    ...(options.appliesTo === undefined ? {} : { appliesTo: options.appliesTo }),
  }
  const settings = decision ? [modelName(model), keep, threshold] : [modelName(model), keep]
  return definePlugin({ id: `ai-filter-${hash(JSON.stringify(settings))}`, steps: [step] })
}

/** The item field `AI.transform()` rewrites. */
export type AITransformField = "title" | "description"

export interface AITransformOptions extends SharedOptions {
  /** A language model or a model ID string. Decision models can't write text. */
  readonly model: LanguageModel
  /** The field to rewrite. */
  readonly field: AITransformField
  /** What to do with it, such as `"Summarise in two sentences"` or `"Translate to Spanish"`. */
  readonly prompt: string
}

/**
 * Rewrites one field of each item with an AI language model, such as to summarise or translate
 * it. Each item is rewritten once and saved; changing the model, field or prompt rewrites them
 * again. Items the model gives no text for stay as they are until the next refresh.
 */
export function transform(options: AITransformOptions): Plugin {
  const prompt = text(options.prompt, "a prompt", "AI.transform")
  const batch = batchSize(options.batch, "AI.transform")
  const { field } = options
  if (field !== "title" && field !== "description")
    throw new InvalidInput({ message: 'AI.transform() rewrites "title" or "description"' })
  const model: LanguageModel | DecisionModel = options.model
  if (isDecisionModel(model))
    throw new InvalidInput({
      message: `AI.transform() needs a language model, and ${modelName(model)} is a decision model, which only answers questions. Use it with AI.filter() instead.`,
    })
  const withText = (item: Item, value: string): Item =>
    field === "title" ? { ...item, title: value } : { ...item, description: value }
  const applyAll: NonNullable<Step["applyAll"]> = (items) =>
    inBatches(items, batch, options.onError, (some) => rewrite(model, field, prompt, some)).pipe(
      Effect.map((texts) =>
        items.map((item, index) => {
          const value = texts[index]
          return value === undefined ? undefined : withText(item, value)
        }),
      ),
    )
  const step: Step = {
    id: "transform",
    version: "1",
    apply: (item, source, context) =>
      applyAll([item], source, context).pipe(Effect.map((results) => results[0] ?? item)),
    applyAll,
    // The saved text on the item's latest version, so the rest of it stays current.
    merge: (item, saved) => withText(item, saved[field]),
    ...(options.appliesTo === undefined ? {} : { appliesTo: options.appliesTo }),
  }
  const settings = [modelName(model), field, prompt]
  return definePlugin({ id: `ai-transform-${hash(JSON.stringify(settings))}`, steps: [step] })
}
