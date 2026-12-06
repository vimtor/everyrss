import type { Effect } from "effect"
import type { Engine } from "../engine.ts"
import { handler } from "../handler.ts"
import type { HandlerOptions } from "../handler.ts"

export type { HandlerOptions } from "../handler.ts"

/**
 * Serves an Effect engine's feeds: give it a `Request`, get an Effect of the `Response`.
 *
 * - `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`: a source's feed, such as `/youtube/@3blue1brown/feed.json`
 * - `/feeds/{id}` and `/feeds/{id}/{format file}`: a custom feed from `defineFeed()`
 * - `/?url={link}`: redirects any supported link to its feed
 */
export const createHandler = (
  engine: Engine,
  options: HandlerOptions = {},
): ((request: Request) => Effect.Effect<Response>) => handler(engine, options)
