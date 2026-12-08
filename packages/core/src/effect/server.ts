import type { Effect } from "effect"
import type { Engine } from "../engine.ts"
import { handler as effectHandler } from "../handler.ts"
import type { HandlerOptions } from "../handler.ts"
import { mcpHandler } from "../mcp.ts"
import type { McpOptions } from "../mcp.ts"

export type { HandlerOptions as Options } from "../handler.ts"
export { filterQuery } from "../filters.ts"
export type { McpOptions } from "../mcp.ts"

/**
 * Serves an Effect engine's feeds: give it a `Request`, get an Effect of the `Response`.
 *
 * - `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`: a source's feed, such as `/youtube/3blue1brown/feed.json`
 * - `/feeds/{id}` and `/feeds/{id}/{format file}`: a custom feed from `Feed.define()`
 * - `/?url={link}`: redirects any supported link to its feed
 *
 * With `filters`, readers can also add `?include=`, `?exclude=`, `?min=`, `?max=`, `?since=`,
 * `?order=` and `?limit=` to any feed address.
 */
export const handler = (
  engine: Engine,
  options: HandlerOptions = {},
): ((request: Request) => Effect.Effect<Response>) => effectHandler(engine, options)

/**
 * Serves MCP clients, such as at `/mcp`: MCP's Streamable HTTP transport, without sessions. Its
 * tools are `find_feed` and `read_feed`. `beforeCall` and `beforeCreate` get each request, for
 * limits.
 */
export const mcp = (
  engine: Engine,
  options: McpOptions = {},
): ((request: Request) => Effect.Effect<Response>) => mcpHandler(engine, options)
