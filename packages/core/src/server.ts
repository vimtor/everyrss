import { Effect } from "effect"
import { handler } from "./handler.ts"
import type { HandlerOptions } from "./handler.ts"
import type { Engine } from "./index.ts"

export type { HandlerOptions } from "./handler.ts"

/**
 * A Fetch handler serving an engine's feeds, for Bun, Deno, Node, Cloudflare Workers, Hono and
 * anything else that speaks `Request` and `Response`:
 *
 * - `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`: a source's feed, such as `/youtube/@3blue1brown/feed.json`
 * - `/feeds/{id}` and `/feeds/{id}/{format file}`: a custom feed from `defineFeed()`
 * - `/?url={link}`: redirects any supported link to its feed
 */
export function createHandler(engine: Engine, options: HandlerOptions = {}) {
  const serve = handler(engine.effect, options)
  return (request: Request): Promise<Response> => Effect.runPromise(serve(request))
}
