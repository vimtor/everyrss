import { Effect } from "effect"
import { handler as effectHandler } from "../handler.ts"
import type { HandlerOptions } from "../handler.ts"
import type { Engine } from "../promise-engine.ts"

export type { HandlerOptions as Options } from "../handler.ts"

/**
 * A Fetch handler serving an engine's feeds, for Bun, Deno, Node, Cloudflare Workers, Hono and
 * anything else that speaks `Request` and `Response`:
 *
 * - `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`: a source's feed, such as `/youtube/3blue1brown/feed.json`
 * - `/feeds/{id}` and `/feeds/{id}/{format file}`: a custom feed from `Feed.define()`
 * - `/?url={link}`: redirects any supported link to its feed
 *
 * With `filters`, readers can also add `?include=`, `?exclude=`, `?min=`, `?max=` and
 * `?limit=` to any feed address.
 */
export function handler(engine: Engine, options: HandlerOptions = {}) {
  const serve = effectHandler(engine.effect, options)
  return (request: Request): Promise<Response> => Effect.runPromise(serve(request))
}
