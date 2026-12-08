import { Effect } from "effect"
import type { EveryRssError } from "../errors.ts"
import { stepPlugin } from "../plugin-core.ts"
import type { StepOptions } from "../plugin-core.ts"
import type { Item, Source } from "../schema.ts"

/** Keep the items an Effect predicate succeeds with true for. */
export const items = (
  predicate: (item: Item, source: Source) => Effect.Effect<boolean, EveryRssError>,
  options: StepOptions = {},
) =>
  stepPlugin("filter", options, (item, source) =>
    predicate(item, source).pipe(Effect.map((keep) => (keep ? item : null))),
  )

export { durationStep as duration, type DurationOptions } from "../plugin-core.ts"
export { dedupe as duplicates, type DuplicatesOptions } from "../dedupe.ts"
export { language, type LanguageOptions } from "../language.ts"
