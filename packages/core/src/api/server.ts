import { Effect } from "effect"
import { handler as effectHandler } from "../handler.ts"
import type { HandlerOptions } from "../handler.ts"
import { mcpHandler } from "../mcp.ts"
import type { McpOptions as EffectMcpOptions } from "../mcp.ts"
import type { Engine } from "../promise-engine.ts"

export type { HandlerOptions as Options } from "../handler.ts"
export { filterQuery } from "../filters.ts"

/**
 * A Fetch handler serving an engine's feeds, for Bun, Deno, Node, Cloudflare Workers, Hono and
 * anything else that speaks `Request` and `Response`:
 *
 * - `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`: a source's feed, such as `/youtube/3blue1brown/feed.json`
 * - `/feeds/{id}` and `/feeds/{id}/{format file}`: a custom feed from `Feed.define()`
 * - `/?url={link}`: redirects any supported link to its feed
 *
 * With `filters`, readers can also add `?include=`, `?exclude=`, `?min=`, `?max=`, `?since=`,
 * `?order=` and `?limit=` to any feed address.
 */
export function handler(engine: Engine, options: HandlerOptions = {}) {
  const serve = effectHandler(engine.effect, options)
  return (request: Request): Promise<Response> => Effect.runPromise(serve(request))
}

export interface McpOptions extends Omit<EffectMcpOptions, "beforeCall" | "beforeCreate"> {
  /** Runs before every tool call, for limits. Throw to answer the call with your error's message. */
  readonly beforeCall?: (request: Request, tool: string) => void | Promise<void>
  /** Runs right before a tool call adds a new source, for limits. Throw to refuse it. */
  readonly beforeCreate?: (request: Request) => void | Promise<void>
}

/**
 * A Fetch handler for MCP clients, such as at `/mcp`: MCP's Streamable HTTP transport, without
 * sessions. Its tools are `find_feed`, a link's feed path and its URL in every format, and
 * `read_feed`, a feed's latest items as compact JSON with the same filters as feed addresses.
 */
export function mcp(engine: Engine, options: McpOptions = {}) {
  const { beforeCall, beforeCreate, ...rest } = options
  const serve = mcpHandler(engine.effect, {
    ...rest,
    ...(beforeCall === undefined
      ? {}
      : {
          beforeCall: (request: Request, tool: string) =>
            Effect.promise(() => Promise.resolve(beforeCall(request, tool))),
        }),
    ...(beforeCreate === undefined
      ? {}
      : {
          beforeCreate: (request: Request) =>
            Effect.promise(() => Promise.resolve(beforeCreate(request))),
        }),
  })
  return (request: Request): Promise<Response> => Effect.runPromise(serve(request))
}
