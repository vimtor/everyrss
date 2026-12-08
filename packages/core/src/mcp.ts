import { Clock, Data, DateTime, Effect, Schema } from "effect"
import type { Engine } from "./engine.ts"
import type { EveryRssError } from "./errors.ts"
import { filters, read as readQuery } from "./filters.ts"
import type { Feed, Item, StoredSource } from "./schema.ts"
import manifest from "../package.json" with { type: "json" }

// Newest first. A client asking for one of these gets it back; any other version gets the newest.
const protocolVersions: readonly string[] = ["2025-06-18", "2025-03-26"]
const latestProtocolVersion = "2025-06-18"
// What a client that sends no MCP-Protocol-Version header speaks, as the specification says.
const defaultProtocolVersion = "2025-03-26"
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

export interface McpOptions {
  /**
   * Where the server's feeds are, for the URLs `find_feed` returns, such as `https://example.com/rss`.
   * Default: the request's origin.
   */
  readonly baseUrl?: string
  /**
   * Origins that may call it from a browser, such as `https://app.example.com`. Requests without an
   * Origin header, as MCP clients outside browsers send, are always allowed. Default: only
   * `baseUrl`'s origin.
   */
  readonly origins?: readonly string[]
  /** Refresh a source when it's read and its feed is older than this. Default: 15 minutes. */
  readonly refreshAfter?: number
  /** Runs before every tool call, for limits. Fail to answer the call with your error's message. */
  readonly beforeCall?: (request: Request, tool: string) => Effect.Effect<void, EveryRssError>
  /** Runs right before a tool call adds a new source, for limits. Fail to refuse it. */
  readonly beforeCreate?: (request: Request) => Effect.Effect<void, EveryRssError>
}

/** What one request's tool calls need: where its feeds are and its limits. */
export interface CallContext {
  readonly baseUrl: string
  readonly refreshAfter: number
  readonly beforeCall?: (tool: string) => Effect.Effect<void, EveryRssError>
  readonly beforeCreate?: Effect.Effect<void, EveryRssError>
}

class ProtocolError extends Data.TaggedError("ProtocolError")<{
  readonly code: number
  readonly message: string
}> {}

const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] })
// @effect-diagnostics-next-line prefer-schema-over-json:off
const encode = (value: unknown) => text(JSON.stringify(value))
const failure = (message: string): ToolResult => ({ ...text(message), isError: true })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const invalidParams = (message: string) => new ProtocolError({ code: -32602, message })

const stringArgument = (args: Record<string, unknown>, name: string) => {
  const value = args[name]
  if (typeof value !== "string" || value.trim() === "")
    return Effect.fail(invalidParams(`${name} must be a non-empty string`))
  return Effect.succeed(value.trim())
}

/** A filter's value as it would appear in a feed's address; lists of words join with commas. */
const filterArgument = (
  args: Record<string, unknown>,
  name: string,
): Effect.Effect<string | null, ProtocolError> => {
  const value = args[name]
  if (value === undefined || value === null) return Effect.succeed(null)
  if (typeof value === "string") return Effect.succeed(value)
  if (typeof value === "number" && Number.isFinite(value)) return Effect.succeed(String(value))
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string"))
    return Effect.succeed(value.join(","))
  return Effect.fail(invalidParams(`${name} must be a string`))
}

// Schemes are case-insensitive, and links from some pages arrive uppercased.
const hasScheme = (value: string) => /^https?:\/\//i.test(value)

// A host's first segment has a dot; a feed path like youtube/3blue1brown doesn't.
const isHost = (value: string) => /^[^/\s?#]+\.[^/\s?#]+(?:\/|$)/.test(value)

/** Drops a trailing format file, so `youtube/3blue1brown/rss.xml` reads as that channel. */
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
  const base = new URL(baseUrl)
  const prefix = base.pathname.replace(/\/+$/, "")
  if (url.origin === base.origin && `${url.pathname}/`.startsWith(`${prefix}/`))
    return withoutFormat(url.pathname.slice(prefix.length), formats).replace(/^\/+/, "")
  url.pathname = withoutFormat(url.pathname, formats) || "/"
  return url.href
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

/** A source's feed as filters see it. */
const document = (source: StoredSource, now: number): Feed => ({
  title: source.name,
  description: "",
  link: source.url,
  image: source.image,
  items: source.feed ?? [],
  sources: [source],
  related: [],
  selfUrl: source.url,
  now,
})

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
    description: `Read the latest items of a feed as compact JSON: title, link, date, description and duration when known. Takes the same filters as a feed's address. Returns the newest ${defaultLimit}, or the oldest with order=oldest, unless limit says otherwise, and at most ${maxLimit}.`,
    inputSchema: {
      type: "object",
      properties: {
        link_or_path: {
          type: "string",
          description:
            "A YouTube, Spotify, Apple Podcasts or Twitch link, a feed path such as youtube/3blue1brown or spotify/2IqXAVFR4e0Bmyjsdc8QzF, or a feed URL that find_feed returned.",
        },
        ...Object.fromEntries(
          filters.map((filter) => [
            filter.name,
            {
              type: filter.type ?? "string",
              description: filter.description,
              ...(filter.values === undefined ? {} : { enum: filter.values }),
            },
          ]),
        ),
      },
      required: ["link_or_path"],
    },
  },
]

/** MCP's JSON-RPC methods over an engine, for one request's context. */
export function protocol(engine: Engine, context: CallContext) {
  const findFeed = (args: Record<string, unknown>) =>
    Effect.gen(function* () {
      const link = yield* stringArgument(args, "link")
      const path = yield* engine.locate(hasScheme(link) ? link : `https://${link}`)
      const urls = Object.fromEntries(
        engine.formats.map((file) => [file, `${context.baseUrl}/${path}/${file}`]),
      )
      return encode({ path, urls })
    })

  const readFeed = (args: Record<string, unknown>) =>
    Effect.gen(function* () {
      const input = feedInput(
        yield* stringArgument(args, "link_or_path"),
        context.baseUrl,
        engine.formats,
      )
      const search = new URLSearchParams({ limit: String(defaultLimit) })
      for (const filter of filters) {
        const value = yield* filterArgument(args, filter.name)
        if (value !== null) search.set(filter.name, value)
      }
      // Refuse bad filters before adding a source for them.
      const query = yield* readQuery(search)
      // The path as find_feed would give it, rather than the key its source is saved under.
      const path = URL.canParse(input) ? yield* engine.locate(input) : engine.canonical(input)
      const source = yield* engine.openPath(path, {
        maxAge: context.refreshAfter,
        ...(context.beforeCreate === undefined ? {} : { beforeCreate: context.beforeCreate }),
      })
      const feed = query.apply(document(source, yield* Clock.currentTimeMillis))
      const items = feed.items.slice(0, maxLimit).map(compact)
      return encode({ path, title: source.name, items })
    })

  const callTool = (name: string, args: Record<string, unknown>) => {
    const run =
      name === "find_feed" ? findFeed(args) : name === "read_feed" ? readFeed(args) : undefined
    if (run === undefined) return Effect.fail(invalidParams(`Unknown tool: ${name}`))
    return (
      context.beforeCall === undefined ? run : Effect.andThen(context.beforeCall(name), run)
    ).pipe(
      Effect.catchIf(
        (error): error is EveryRssError => error._tag !== "ProtocolError",
        (error) => Effect.succeed(failure(error.message)),
      ),
      // A bug, or a Promise hook that threw, answers the call instead of failing the request.
      Effect.catchDefect((defect) =>
        Effect.succeed(
          failure(
            defect instanceof Error && defect.message !== "" ? defect.message : "Tool failed",
          ),
        ),
      ),
    )
  }

  const answer = (
    id: Id,
    method: string,
    params: Record<string, unknown>,
  ): Effect.Effect<unknown, ProtocolError> => {
    switch (method) {
      case "initialize": {
        const requested = params.protocolVersion
        const supported = protocolVersions.find((candidate) => candidate === requested)
        return Effect.succeed({
          protocolVersion: supported ?? latestProtocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "everyrss", version: manifest.version },
        })
      }
      case "ping":
        return Effect.succeed({})
      case "tools/list":
        return Effect.succeed({ tools })
      case "tools/call": {
        const name = params.name
        if (typeof name !== "string") return Effect.fail(invalidParams("name must be a string"))
        const args = params.arguments ?? {}
        if (!isRecord(args)) return Effect.fail(invalidParams("arguments must be an object"))
        return callTool(name, args)
      }
      default:
        return Effect.fail(new ProtocolError({ code: -32601, message: "Method not found" }))
    }
  }

  /** Answers one JSON-RPC message, or returns null for notifications and responses. */
  const request = (message: unknown): Effect.Effect<JsonRpcResponse | null> => {
    if (isRecord(message) && message.jsonrpc === "2.0" && !("method" in message))
      return Effect.succeed(null)
    if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      const invalidId = isRecord(message) ? message.id : undefined
      return Effect.succeed({
        jsonrpc: "2.0",
        id: typeof invalidId === "string" || typeof invalidId === "number" ? invalidId : null,
        error: { code: -32600, message: "Invalid Request" },
      })
    }
    if (!("id" in message)) return Effect.succeed(null)
    const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null
    const params = isRecord(message.params) ? message.params : {}
    return answer(id, message.method, params).pipe(
      Effect.map((result): JsonRpcResponse => ({ jsonrpc: "2.0", id, result })),
      Effect.catch((error) =>
        Effect.succeed<JsonRpcResponse>({
          jsonrpc: "2.0",
          id,
          error: { code: error.code, message: error.message },
        }),
      ),
      Effect.catchDefect((defect) =>
        Effect.succeed<JsonRpcResponse>({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message:
              defect instanceof Error && defect.message !== "" ? defect.message : "Internal error",
          },
        }),
      ),
    )
  }

  return { request }
}

const headers = { "content-type": "application/json", "cache-control": "no-store" }

const json = (body: unknown, status = 200) => Response.json(body, { status, headers })

const rpcError = (status: number, code: number, message: string) =>
  json({ jsonrpc: "2.0", id: null, error: { code, message } }, status)

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

/**
 * MCP's Streamable HTTP transport, without sessions: each POST carries a JSON-RPC message or a
 * batch and gets its answers as JSON. See `Server.mcp()`.
 */
export function mcpHandler(engine: Engine, options: McpOptions = {}) {
  const { beforeCall, beforeCreate } = options
  const refreshAfter = options.refreshAfter ?? 15 * 60_000
  const configured = options.baseUrl?.replace(/\/+$/, "")
  const origins = new Set([
    ...(options.origins ?? []),
    ...(configured === undefined ? [] : [new URL(configured).origin]),
  ])

  return (request: Request): Effect.Effect<Response> =>
    Effect.gen(function* () {
      if (request.method !== "POST")
        return new Response("Method not allowed", {
          status: 405,
          headers: { allow: "POST", "content-type": "text/plain; charset=utf-8" },
        })
      // Browsers send an Origin; other sites, and DNS rebinding, mustn't reach the tools.
      const origin = request.headers.get("origin")
      if (origin !== null && !origins.has(origin))
        return rpcError(403, -32000, `Origin not allowed: ${origin}`)
      const requested = request.headers.get("mcp-protocol-version") ?? defaultProtocolVersion
      if (!protocolVersions.includes(requested))
        return rpcError(400, -32000, `Unsupported MCP-Protocol-Version: ${requested}`)
      const body = yield* Effect.promise(() => request.text().catch(() => ""))
      const parsed = yield* decodeJson(body).pipe(Effect.option)
      if (parsed._tag === "None") return rpcError(400, -32700, "Parse error")
      const server = protocol(engine, {
        baseUrl: configured ?? new URL(request.url).origin,
        refreshAfter,
        ...(beforeCall === undefined
          ? {}
          : { beforeCall: (tool: string) => beforeCall(request, tool) }),
        ...(beforeCreate === undefined ? {} : { beforeCreate: beforeCreate(request) }),
      })
      const message = parsed.value
      if (!Array.isArray(message)) {
        const response = yield* server.request(message)
        return response === null ? new Response(null, { status: 202 }) : json(response)
      }
      if (message.length === 0) return rpcError(400, -32600, "Invalid Request")
      const responses = (yield* Effect.forEach(message, server.request)).filter(
        (response) => response !== null,
      )
      return responses.length === 0 ? new Response(null, { status: 202 }) : json(responses)
    })
}
