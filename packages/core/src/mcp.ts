// @effect-diagnostics-next-line nodeBuiltinImport:off
import { existsSync, readFileSync } from "node:fs"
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
import { localPlugins } from "./local.ts"
import { memoryStore } from "./store-core.ts"

// Newest first. A client asking for one of these gets it back; any other version gets the newest.
const protocolVersions = ["2025-06-18", "2025-03-26", "2024-11-05"] as const
const latestProtocolVersion = protocolVersions[0]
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
  return value.trim()
}

// Schemes are case-insensitive, and links from some pages arrive uppercased.
const hasScheme = (value: string) => /^https?:\/\//i.test(value)

// A host's first segment has a dot; a feed path like youtube/@3blue1brown doesn't.
const isHost = (value: string) => /^[^/\s?#]+\.[^/\s?#]+(?:\/|$)/.test(value)

/** Drops a trailing format file, so `youtube/@3blue1brown/rss.xml` reads as that channel. */
const withoutFormat = (path: string, formats: readonly string[]) => {
  const trimmed = path.replace(/\/+$/, "")
  const file = formats.find((format) => trimmed.endsWith(`/${format}`))
  return file === undefined || trimmed.length <= file.length + 1
    ? trimmed
    : trimmed.slice(0, -file.length - 1)
}

/**
 * A link or feed path as `openPath` wants it: links copied without their scheme, and URLs of the
 * server's own feeds that `find_feed` returns, are both fine.
 */
const feedInput = (input: string, baseUrl: string, formats: readonly string[]) => {
  const value = input.trim()
  const url = URL.canParse(value)
    ? new URL(value)
    : isHost(value)
      ? new URL(`https://${value}`)
      : undefined
  if (url === undefined) return withoutFormat(value, formats)
  if (url.origin === new URL(baseUrl).origin)
    return withoutFormat(url.pathname, formats).replace(/^\/+/, "")
  url.pathname = withoutFormat(url.pathname, formats) || "/"
  return url.href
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
      "Find the feed path and the URL of every format for a YouTube channel, playlist, video, Shorts or livestream, a Spotify show or episode, an Apple Podcasts show or a Twitch channel.",
    inputSchema: {
      type: "object",
      properties: {
        link: {
          type: "string",
          description:
            "A YouTube, Spotify, Apple Podcasts or Twitch link, with or without https://, such as youtube.com/@3blue1brown or open.spotify.com/show/2IqXAVFR4e0Bmyjsdc8QzF.",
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
            "A YouTube, Spotify, Apple Podcasts or Twitch link, a feed path such as youtube/@3blue1brown or spotify/2IqXAVFR4e0Bmyjsdc8QzF, or a feed URL that find_feed returned.",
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
          description:
            "YouTube, Spotify, Apple Podcasts or Twitch links, or feed paths. One or more.",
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

const Manifest = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String, version: Schema.String }),
)

/**
 * The package's version. Its package.json sits next to the built files in the published package and
 * one folder above the sources in the workspace.
 */
const packageVersion = () => {
  for (const path of ["./package.json", "../package.json"]) {
    const url = new URL(path, import.meta.url)
    if (!existsSync(url)) continue
    const manifest = Schema.decodeSync(Manifest)(readFileSync(url, "utf8"))
    if (manifest.name === "everyrss") return manifest.version
  }
  return "0.0.0"
}

export interface McpServerOptions {
  /** The public instance's address, used by find_feed. Default: https://everyrss.com. */
  readonly baseUrl?: string
  /** The version in serverInfo. Default: the package's. */
  readonly version?: string
}

export function createMcpServer(engine: Engine, options: McpServerOptions = {}) {
  const baseUrl = (options.baseUrl ?? "https://everyrss.com").replace(/\/$/, "")
  const version = options.version ?? packageVersion()

  const findFeed = async (args: Record<string, unknown>) => {
    const link = stringArgument(args, "link")
    const input = hasScheme(link) ? link : `https://${link}`
    const path = await engine.locate(input)
    const urls = Object.fromEntries(
      engine.formats.map((file) => [file, `${baseUrl}/${path}/${file}`]),
    )
    return encode({ path, urls })
  }

  const readFeed = async (args: Record<string, unknown>) => {
    const input = feedInput(stringArgument(args, "link_or_path"), baseUrl, engine.formats)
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
    const inputs = [...new Set(links.map((link) => feedInput(link, baseUrl, engine.formats)))]
    const sources = await Promise.all(
      inputs.map((input) => engine.openPath(input, { maxAge: refreshAfter })),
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
      if (error instanceof ProtocolError) throw error
      if (isEveryRssError(error)) return failure(error.message)
      // A bug shouldn't end the server while a client waits for an answer.
      return failure(error instanceof Error && error.message !== "" ? error.message : "Tool failed")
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
          const supported = protocolVersions.find((version) => version === requested)
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: supported ?? latestProtocolVersion,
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
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message:
            error instanceof Error && error.message !== "" ? error.message : "Internal error",
        },
      }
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

/**
 * The MCP server's engine: a memory store and the CLI's built-in plugins, with enough items per feed
 * for `read_feed`'s largest limit.
 */
export const createLocalEngine = (env: Readonly<Record<string, string | undefined>>) =>
  createEngine({ store: memoryStore(), plugins: localPlugins(env), limit: maxLimit })
