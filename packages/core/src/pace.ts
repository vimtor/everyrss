import { Effect, Option, Schema } from "effect"
import { InvalidInput } from "./errors.ts"
import { parseSpan } from "./plugin-core.ts"
import type { DurationSpan, Plugin, Step } from "./plugin-core.ts"
import type { Item, Source } from "./schema.ts"

export interface PaceOptions {
  /**
   * New items a source can add per `per` before the rest wait their turn, or twice its usual
   * busiest `per` if that's more. Default: 5.
   */
  readonly max?: number
  /** Seconds, or a string such as `"12h"` or `"1d"`. Default: `"1d"`. */
  readonly per?: DurationSpan
  /** Defaults to `pace`. */
  readonly id?: string
  /** Only run for some sources. */
  readonly appliesTo?: (source: Source) => boolean
}

/**
 * When the step first saw an item and when it showed it, in milliseconds, and whether it waited its
 * turn. Neither time: the item was there when pacing started. Seen but not shown: it's waiting.
 */
const Entry = Schema.Struct({
  seen: Schema.optionalKey(Schema.Finite),
  shown: Schema.optionalKey(Schema.Finite),
  paced: Schema.optionalKey(Schema.Literal(true)),
})
type Entry = { seen?: number; shown?: number; paced?: true }

const State = Schema.fromJsonString(Schema.Record(Schema.String, Entry))
const decodeState = Schema.decodeUnknownOption(State)
const encodeState = Schema.encodeSync(State)

const visible = (entry: Entry | undefined) => entry?.seen === undefined || entry.shown !== undefined

/**
 * How many items a source publishes in its busiest `span`, from their dates. When they all fit in
 * less than one, as a busy channel's latest 15 can, it's what they'd make over a whole one, counted
 * over half a `span` at least: items that came out together, such as a new show's first episodes,
 * say little about how often it publishes, so they never count for more than twice themselves.
 */
function usual(dates: readonly number[], span: number) {
  const sorted = [...dates].sort((a, b) => a - b)
  const first = sorted[0]
  const last = sorted.at(-1)
  if (first === undefined || last === undefined) return 0
  if (sorted.length > 1 && last - first < span)
    return Math.ceil((sorted.length * span) / Math.max(span / 2, last - first))
  let start = 0
  let most = 0
  for (const [end, date] of sorted.entries()) {
    while (date - (sorted[start] ?? date) >= span) start++
    most = Math.max(most, end - start + 1)
  }
  return most
}

/**
 * Drips a sudden flood of new items into a source's feed instead of showing them all at once, such
 * as a podcast uploading its back catalog again. Once more than `max` new items arrive within
 * `per`, the rest wait and appear at that rate, newest first, with their own dates. While the
 * flood lasts, newer items go first; once it's over, new items show right away. A source's first
 * fetch, and the items a feed had when the step was added, are never held back, and a source that
 * usually publishes more gets twice its usual busiest `per`.
 */
export function pace(options: PaceOptions = {}): Plugin {
  const max = options.max ?? 5
  if (!Number.isSafeInteger(max) || max < 1)
    throw new InvalidInput({ message: "Transform.pace() needs a max of 1 or more" })
  const per = options.per ?? "1d"
  const seconds = typeof per === "number" ? per : parseSpan(per)
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0)
    throw new InvalidInput({ message: `Transform.pace() doesn't understand ${per} as a per` })
  const span = seconds * 1000

  const run = (items: readonly Item[], now: number, saved: Record<string, Entry>) => {
    const since = now - span
    const recently = (time: number | undefined) => time !== undefined && time > since
    const known = new Map<string, Entry>(
      Object.entries(saved).map(([key, entry]) => [key, { ...entry }]),
    )
    // What the source usually publishes: items that were there before pacing, and ones shown as
    // soon as they arrived, once they're a `per` old so a flood can't raise it as it comes in.
    const ordinary = items.filter((item) => {
      const entry = known.get(item.key)
      return (
        entry !== undefined &&
        (entry.seen === undefined ||
          (!recently(entry.seen) && entry.shown !== undefined && entry.paced !== true))
      )
    })
    const allowance = Math.max(
      max,
      2 *
        usual(
          ordinary.map((item) => item.publishedAt),
          span,
        ),
    )
    for (const item of items) if (!known.has(item.key)) known.set(item.key, { seen: now })
    const entries = [...known.values()]
    // Few new items within `per`: they're new episodes, so they show at once.
    if (entries.filter((entry) => recently(entry.seen)).length <= allowance)
      for (const entry of entries)
        if (entry.shown === undefined && recently(entry.seen)) entry.shown = now
    let turns = allowance - entries.filter((entry) => recently(entry.shown)).length
    const waiting = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !visible(known.get(item.key)))
      .sort((a, b) => b.item.publishedAt - a.item.publishedAt || a.index - b.index)
    for (const { item } of waiting) {
      const entry = known.get(item.key)
      if (turns <= 0 || entry === undefined) break
      entry.shown = now
      entry.paced = true
      turns--
    }
    // Items gone from the source are forgotten once they no longer count towards a `per`.
    const present = new Set(items.map((item) => item.key))
    const kept = [...known].filter(
      ([key, entry]) => present.has(key) || recently(entry.seen) || recently(entry.shown),
    )
    return {
      items: items.filter((item) => visible(known.get(item.key))),
      state: encodeState(Object.fromEntries(kept)),
    }
  }

  const step: Step = {
    id: "pace",
    version: "1",
    apply: (item) => Effect.succeed(item),
    applyWithState: (items, _source, context, saved) =>
      Effect.gen(function* () {
        const previous = saved === undefined ? Option.none() : decodeState(saved)
        if (Option.isNone(previous))
          return {
            items,
            state: encodeState(Object.fromEntries(items.map((item) => [item.key, {}]))),
          }
        return run(items, yield* context.now, previous.value)
      }),
  }
  const id = options.id ?? "pace"
  return {
    id,
    steps: [options.appliesTo === undefined ? step : { ...step, appliesTo: options.appliesTo }],
  }
}
