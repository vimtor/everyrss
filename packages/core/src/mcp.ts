import { DateTime, Schema } from "effect"
import type { Item } from "./schema.ts"
import {
  InvalidInput,
  NotFound,
  RateLimited,
  StorageError,
  Unavailable,
  UpstreamError,
} from "./errors.ts"
import type { EveryRssError } from "./errors.ts"
import type { Engine } from "./promise-engine.ts"
import { createEngine } from "./promise-engine.ts"
import { localPlugins } from "./cli.ts"
import { memoryStore } from "./store-core.ts"

const protocolVersion = "2024-11-05"
const serverVersion = "0.5.1"
const refreshAfter = 15 * 60_000
const defaultLimit = 20
const maxLimit = 100

type Id = string | number | null

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0"
  readonly id: Id
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string }
}

interface ToolResult {
  readonly content: readonly { readonly type: "text"; readonly text: string }[]
  readonly isError?: boolean
}

interface Tool {
  readonly name: string
  readonly description: string
  readonly inputSchema: {
    readonly type: "object"
    readonly properties: Record<string, unknown>
    readonly required?: readonly string[]
  }
}

const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] })
const encode = (value: unknown) => text(JSON.stringify(value))
const failure = (message: string): ToolResult => ({ ...text(message), isError: true })

class ProtocolError {
  readonly message: string
  constructor(
    readonly code: number,
    message: string,
  ) {
    this.message = message
  }
}

const isEveryRssError = (error: unknown): error is EveryRssError =>
  Schema.is(InvalidInput)(error) ||
  Schema.is(NotFound)(error) ||
  Schema.is(RateLimited)(error) ||
  Schema.is(Unavailable)(error) ||
  Schema.is(UpstreamError)(error) ||
  Schema.is(StorageError)(error)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const stringArgument = (args: Record<string, unknown>, name: string) => {
  const value = args[name]
  if (typeof value !== "string" || value.trim() === "")
    throw new ProtocolError(-32602, `${name} must be a non-empty string`)
  return value
}

const limitArgument = (args: Record<string, unknown>) => {
  const value = args.limit
  if (value === undefined) return defaultLimit
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new ProtocolError(-32602, "limit must be a number")
  return Math.max(1, Math.min(maxLimit, Math.floor(value)))
}

/** The fields of an item that a reader needs, named for compact JSON. */
const compact = (item: Item) => {
  const entry: Record<string, unknown> = {
    title: item.title,
    link: item.url,
    date: DateTime.formatIso(DateTime.makeUnsafe(item.publishedAt)),
    description: item.description,
  }
  if (item.duration !== null) entry.duration = item.duration
  return entry
}

const tools: readonly Tool[] = [
  {
    name: "find_feed",
    description:
      "Find the feed path and the URL of every format for a YouTube channel, video, Shorts or livestream, or a Spotify show or episode.",
    inputSchema: {
      type: "object",
      properties: {
        link: {
          type: "string",
          description:
            "A YouTube or Spotify link, with or without https://, such as youtube.com/@3blue1brown or open.spotify.com/show/2IqXAVFR4e0Bmyjsdc8QzF.",
        },
      },
      required: ["link"],
    },
  },
  {
    name: "read_feed",
    description:
      "Read the latest items of a feed as compact JSON: title, link, date, description and duration when known.",
    inputSchema: {
      type: "object",
      properties: {
        link_or_path: {
          type: "string",
          description:
            "A YouTube or Spotify link, or a feed path such as youtube/@3blue1brown or spotify/2IqXAVFR4e0Bmyjsdc8QzF.",
        },
        limit: {
          type: "number",
          description: "How many items to return, newest first. Default 20, at most 100.",
        },
      },
      required: ["link_or_path"],
    },
  },
  {
    name: "merge",
    description: "Merge several feeds into one list of items, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        links: {
          type: "array",
          items: { type: "string" },
          description: "YouTube or Spotify links, or feed paths. One or more.",
        },
        limit: {
          type: "number",
          description: "How many items to return, newest first. Default 20, at most 100.",
        },
      },
      required: ["links"],
    },
  },
]

export interface McpServerOptions {
  /** The public instance's address, used by find_feed. Default: https://everyrss.com. */
  readonly baseUrl?: string
  readonly version?: string
}

export function createMcpServer(engine: Engine, options: McpServerOptions = {}) {
  const baseUrl = (options.baseUrl ?? "https://everyrss.com").replace(/\/$/, "")
  const version = options.version ?? serverVersion

  const findFeed = async (args: Record<string, unknown>) => {
    const link = stringArgument(args, "link")
    const input = /^https?:\/\//.test(link) ? link : `https://${link}`
    const path = await engine.locate(input)
    const urls = Object.fromEntries(
      engine.formats.map((file) => [file, `${baseUrl}/${path}/${file}`]),
    )
    return encode({ path, urls })
  }

  const readFeed = async (args: Record<string, unknown>) => {
    const input = stringArgument(args, "link_or_path")
    const limit = limitArgument(args)
    const source = await engine.openPath(input, { maxAge: refreshAfter })
    const items = (source.feed ?? []).slice(0, limit).map(compact)
    return encode({ path: `${source.provider}/${source.key}`, title: source.name, items })
  }

  const merge = async (args: Record<string, unknown>) => {
    const links = args.links
    if (
      !Array.isArray(links) ||
      links.length === 0 ||
      links.some((link): boolean => typeof link !== "string" || link.trim() === "")
    )
      throw new ProtocolError(-32602, "links must be a non-empty array of strings")
    const limit = limitArgument(args)
    const sources = await Promise.all(
      links.map((link) => engine.openPath(link, { maxAge: refreshAfter })),
    )
    const items = new Map<string, Item>()
    for (const source of sources) for (const item of source.feed ?? []) items.set(item.key, item)
    const merged = [...items.values()]
      .sort((a, b) => b.publishedAt - a.publishedAt || a.key.localeCompare(b.key))
      .slice(0, limit)
      .map(compact)
    return encode({ title: "everyrss", items: merged })
  }

  const callTool = async (name: string, args: Record<string, unknown>) => {
    try {
      switch (name) {
        case "find_feed":
          return await findFeed(args)
        case "read_feed":
          return await readFeed(args)
        case "merge":
          return await merge(args)
        default:
          throw new ProtocolError(-32602, `Unknown tool: ${name}`)
      }
    } catch (error) {
      if (isEveryRssError(error)) return failure(error.message)
      throw error
    }
  }

  const request = async (message: unknown): Promise<JsonRpcResponse | null> => {
    if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      const invalidId = isRecord(message) ? message.id : undefined
      return {
        jsonrpc: "2.0",
        id: typeof invalidId === "string" || typeof invalidId === "number" ? invalidId : null,
        error: { code: -32600, message: "Invalid Request" },
      }
    }
    const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null
    const notification = !("id" in message)
    const params = isRecord(message.params) ? message.params : {}
    try {
      switch (message.method) {
        case "initialize": {
          const requested = params.protocolVersion
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion:
                typeof requested === "string" && requested !== "" ? requested : protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "everyrss", version },
            },
          }
        }
        case "notifications/initialized":
          return null
        case "ping":
          return { jsonrpc: "2.0", id, result: {} }
        case "tools/list":
          return { jsonrpc: "2.0", id, result: { tools } }
        case "tools/call": {
          const name = params.name
          if (typeof name !== "string") throw new ProtocolError(-32602, "name must be a string")
          const args = params.arguments ?? {}
          if (!isRecord(args)) throw new ProtocolError(-32602, "arguments must be an object")
          const result = await callTool(name, args)
          return { jsonrpc: "2.0", id, result }
        }
        default:
          if (notification) return null
          return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }
      }
    } catch (error) {
      if (notification) return null
      if (error instanceof ProtocolError)
        return { jsonrpc: "2.0", id, error: { code: error.code, message: error.message } }
      throw error
    }
  }

  const handleLine = async (line: string) => {
    if (line.trim() === "") return null
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      const response: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      }
      return JSON.stringify(response)
    }
    const response = await request(message)
    return response === null ? null : JSON.stringify(response)
  }

  return { tools, request, handleLine }
}

export type McpServer = ReturnType<typeof createMcpServer>

/** Serves newline-delimited JSON-RPC messages from a stream, one response per line. */
export async function serve(
  server: McpServer,
  input: AsyncIterable<string | Uint8Array>,
  output: { write(chunk: string): unknown },
) {
  const decoder = new TextDecoder()
  let buffer = ""
  const lines = async (line: string) => {
    const response = await server.handleLine(line)
    if (response !== null) output.write(`${response}\n`)
  }
  for await (const chunk of input) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
    let newline = buffer.indexOf("\n")
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "")
      buffer = buffer.slice(newline + 1)
      await lines(line)
      newline = buffer.indexOf("\n")
    }
  }
  buffer += decoder.decode()
  if (buffer.trim() !== "") await lines(buffer.replace(/\r$/, ""))
}

/** The local engine the CLI and MCP server share: memory store, built-in plugins. */
export const createLocalEngine = (env: Readonly<Record<string, string | undefined>>) =>
  createEngine({ store: memoryStore(), plugins: localPlugins(env) })
