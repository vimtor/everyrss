import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Engine, Format, Plugin, RateLimited, Server, Store, YouTube } from "../src/index.ts"
import type { Item } from "../src/index.ts"
import * as Effectful from "../src/effect/index.ts"
import { filters } from "../src/filters.ts"
import { protocol } from "../src/mcp.ts"
import type { JsonRpcResponse } from "../src/mcp.ts"
import { testEngine } from "../src/testing.ts"
import { channelPage, item, playlist, reply } from "./fixtures.ts"

const manifest = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
  version: string
}

const feeds = new Map<string, readonly Item[]>([
  ["one", [item("a", 1000, { title: "A", duration: 60_000 }), item("b", 2000, { title: "B" })]],
  ["two", [item("b", 2000, { title: "B" }), item("c", 3000, { title: "C" })]],
  ["empty", []],
  [
    "many",
    Array.from({ length: 120 }, (_, index) =>
      item(`m${index}`, 10_000 + index, { title: `M${index}` }),
    ),
  ],
])

const plugin = Plugin.define({
  id: "test",
  providers: [
    {
      id: "test",
      matches: (url) => url.hostname === "test.example",
      ref: (url) => url.pathname.slice(1) || undefined,
      url: (ref) => new URL(`https://test.example/${ref}`),
      resolve: async (url) => ({
        key: url.pathname.slice(1),
        url: url.href,
        name: `Channel ${url.pathname.slice(1)}`,
        image: null,
      }),
      fetch: async (source) => ({ items: feeds.get(source.key) ?? [] }),
    },
  ],
})

const testPlugins = [plugin, Format.rss(), Format.json(), Format.matter()]

function setup() {
  const engine = Engine.create({ store: Store.memory(), plugins: testPlugins, limit: 100 })
  const server = protocol(engine.effect, { baseUrl: "https://everyrss.com", refreshAfter: 900_000 })
  const request = (method: string, params?: unknown) =>
    Effect.runPromise(
      server.request({
        jsonrpc: "2.0",
        id: 1,
        method,
        ...(params === undefined ? {} : { params }),
      }),
    )
  const call = (name: string, args: Record<string, unknown>) =>
    request("tools/call", { name, arguments: args })
  return { server, request, call }
}

const content = (response: JsonRpcResponse | null) => {
  const result = response?.result as { content: { text: string }[] } | undefined
  return JSON.parse(result?.content[0]?.text ?? "null") as Record<string, unknown>
}

const post = (serve: (request: Request) => Promise<Response>, body: unknown, headers = {}) =>
  serve(
    new Request("https://feeds.example/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )

const rpc = (id: number, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
})

test("The MCP server initializes, lists its tools and answers ping", async () => {
  const { server, request } = setup()
  const initialized = await request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  })
  expect(initialized?.result).toEqual({
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
    serverInfo: { name: "everyrss", version: manifest.version },
  })
  expect(initialized?.id).toBe(1)
  expect(
    await Effect.runPromise(
      server.request({ jsonrpc: "2.0", method: "notifications/initialized" }),
    ),
  ).toBeNull()
  const list = await request("tools/list")
  const listed = (list?.result as { tools: { name: string }[] } | undefined)?.tools ?? []
  expect(listed.map((tool) => tool.name)).toEqual(["find_feed", "read_feed"])
  expect((await request("ping"))?.result).toEqual({})
})

test("read_feed takes every URL filter as an argument, with its description", async () => {
  const { request } = setup()
  const list = await request("tools/list")
  const tools = (
    list!.result as {
      tools: {
        name: string
        inputSchema: { properties: Record<string, { description: string; enum?: string[] }> }
      }[]
    }
  ).tools
  const properties = tools.find((tool) => tool.name === "read_feed")?.inputSchema.properties ?? {}
  expect(Object.keys(properties)).toEqual(["link_or_path", ...filters.map((filter) => filter.name)])
  for (const filter of filters)
    expect(properties[filter.name]?.description).toBe(filter.description)
  expect(properties.order?.enum).toEqual(["newest", "oldest"])
})

test("find_feed returns the feed path and a URL for every format", async () => {
  const { call } = setup()
  const feed = content(await call("find_feed", { link: "test.example/one" }))
  expect(feed).toEqual({
    path: "test/one",
    urls: {
      "rss.xml": "https://everyrss.com/test/one/rss.xml",
      "feed.json": "https://everyrss.com/test/one/feed.json",
      "matter.xml": "https://everyrss.com/test/one/matter.xml",
    },
  })
})

test("read_feed returns compact items, newest first, up to the limit", async () => {
  const { call } = setup()
  const feed = content(
    await call("read_feed", { link_or_path: "https://test.example/one", limit: 1 }),
  )
  expect(feed).toEqual({
    path: "test/one",
    title: "Channel one",
    items: [
      {
        title: "B",
        link: "https://example.com/b",
        date: "1970-01-01T00:00:02.000Z",
        description: "",
      },
    ],
  })
  const again = content(await call("read_feed", { link_or_path: "test/one" }))
  expect((again.items as { duration?: number }[]).map((entry) => entry.duration)).toEqual([
    undefined,
    60_000,
  ])
})

test("read_feed filters like a feed's address", async () => {
  const { call } = setup()
  const titles = async (args: Record<string, unknown>) =>
    (
      content(await call("read_feed", { link_or_path: "test/many", ...args })).items as {
        title: string
      }[]
    ).map((entry) => entry.title)
  expect(await titles({ include: "m1,m2", limit: 3 })).toEqual(["M119", "M118", "M117"])
  expect(await titles({ include: ["m5"], exclude: "m50, m51", limit: "2" })).toEqual(["M59", "M58"])
  expect(await titles({})).toHaveLength(20)
  // The feed holds the newest 100, so its oldest is M20.
  expect(await titles({ order: "oldest", limit: 3 })).toEqual(["M20", "M21", "M22"])
  expect(await titles({ order: "oldest" })).toHaveLength(20)
  const durations = async (args: Record<string, unknown>) =>
    (
      content(await call("read_feed", { link_or_path: "test/one", ...args })).items as {
        title: string
      }[]
    ).map((entry) => entry.title)
  expect(await durations({ min: "30s" })).toEqual(["B", "A"])
  expect(await durations({ min: "2m" })).toEqual(["B"])
  expect(await durations({ max: "1m" })).toEqual(["B", "A"])
  expect(await durations({ max: "59" })).toEqual(["B"])
  expect(
    (await call("read_feed", { link_or_path: "test/one", min: "soon" }))?.result,
  ).toMatchObject({ isError: true })
  const refused = await call("read_feed", { link_or_path: "test/many", limit: 0 })
  expect(refused?.result).toEqual({
    content: [{ type: "text", text: 'limit must be a positive whole number, not "0"' }],
    isError: true,
  })
  expect((await call("read_feed", { link_or_path: "test/many", include: {} }))?.error?.code).toBe(
    -32602,
  )
})

test("Tool failures are isError results, and protocol mistakes are JSON-RPC errors", async () => {
  const { server, call, request } = setup()
  const failed = await call("read_feed", { link_or_path: "https://elsewhere.example/one" })
  expect(failed?.result).toMatchObject({
    content: [{ type: "text", text: "No provider supports this URL" }],
    isError: true,
  })
  expect((await call("merge", { links: ["test/one"] }))?.error?.code).toBe(-32602)
  expect((await call("find_feed", {}))?.error?.code).toBe(-32602)
  expect((await request("nope"))?.error?.code).toBe(-32601)
  expect(await Effect.runPromise(server.request({ jsonrpc: "2.0", method: "nope" }))).toBeNull()
  expect((await Effect.runPromise(server.request({ id: 2, method: "ping" })))?.error).toEqual({
    code: -32600,
    message: "Invalid Request",
  })
})

test("Links without their scheme and find_feed's own URLs read the same feed", async () => {
  const { call } = setup()
  const found = content(await call("find_feed", { link: "  test.example/one  " }))
  const urls = found.urls as Record<string, string>
  expect(content(await call("find_feed", { link: "HTTPS://test.example/one" }))).toEqual(found)
  const bare = content(await call("read_feed", { link_or_path: "test.example/one" }))
  const url = content(await call("read_feed", { link_or_path: urls["rss.xml"] }))
  const file = content(await call("read_feed", { link_or_path: "test/one/matter.xml" }))
  expect(bare.path).toBe("test/one")
  expect(url).toEqual(bare)
  expect(file).toEqual(bare)
  expect(content(await call("read_feed", { link_or_path: "test/empty" })).items).toEqual([])
})

test("read_feed returns up to 100 items, newest first", async () => {
  const { call } = setup()
  const feed = content(await call("read_feed", { link_or_path: "test/many", limit: 500 }))
  const items = feed.items as { title: string }[]
  expect(items).toHaveLength(100)
  expect(items.slice(0, 1).map((entry) => entry.title)).toEqual(["M119"])
  expect(items.slice(-1).map((entry) => entry.title)).toEqual(["M20"])
})

test("initialize answers with a protocol version it supports", async () => {
  const { request } = setup()
  const version = async (protocolVersion: string) =>
    (
      (await request("initialize", { protocolVersion }))?.result as
        | { protocolVersion: string }
        | undefined
    )?.protocolVersion
  expect(await version("2025-03-26")).toBe("2025-03-26")
  expect(await version("1999-01-01")).toBe("2025-06-18")
})

test("Server.mcp() answers POSTed JSON-RPC as JSON, with URLs on its own origin", async () => {
  const serve = Server.mcp(
    Engine.create({ store: Store.memory(), plugins: testPlugins, limit: 100 }),
  )
  const initialized = await post(
    serve,
    rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {} }),
  )
  expect(initialized.status).toBe(200)
  expect(initialized.headers.get("content-type")).toBe("application/json")
  expect(initialized.headers.get("cache-control")).toBe("no-store")
  expect(await initialized.json()).toMatchObject({
    jsonrpc: "2.0",
    id: 1,
    result: { protocolVersion: "2025-06-18", serverInfo: { name: "everyrss" } },
  })
  const headers = { "mcp-protocol-version": "2025-06-18" }
  const listed = (await (await post(serve, rpc(2, "tools/list"), headers)).json()) as {
    result: { tools: { name: string }[] }
  }
  expect(listed.result.tools.map((tool) => tool.name)).toEqual(["find_feed", "read_feed"])
  const found = (await (
    await post(
      serve,
      rpc(3, "tools/call", { name: "find_feed", arguments: { link: "test.example/one" } }),
      headers,
    )
  ).json()) as JsonRpcResponse
  expect(content(found).urls).toMatchObject({
    "rss.xml": "https://feeds.example/test/one/rss.xml",
  })
})

test("read_feed over HTTP reads a YouTube channel with filters", async () => {
  const engine = testEngine({
    plugins: [YouTube.rss({ lists: ["videos"] }), Format.rss()],
    routes: (url) =>
      url.pathname === "/@3blue1brown"
        ? reply(channelPage)
        : reply(
            playlist([
              { id: "linear", day: 1 },
              { id: "calculus", day: 2 },
              { id: "sponsor", day: 3 },
              { id: "topology", day: 4 },
            ]),
          ),
  })
  const response = await post(
    Server.mcp(engine, { baseUrl: "https://example.com/rss/" }),
    rpc(1, "tools/call", {
      name: "read_feed",
      arguments: { link_or_path: "youtube.com/@3blue1brown", exclude: "sponsor", limit: 2 },
    }),
  )
  const feed = content((await response.json()) as JsonRpcResponse)
  // The path the link has, as find_feed gives it, not the channel ID it's saved under.
  expect(feed.path).toBe("youtube/3blue1brown")
  expect((feed.items as { title: string }[]).map((entry) => entry.title)).toEqual([
    "topology & more",
    "calculus & more",
  ])
  const again = await post(
    Server.mcp(engine, { baseUrl: "https://example.com/rss/" }),
    rpc(2, "tools/call", {
      name: "read_feed",
      arguments: { link_or_path: "https://example.com/rss/youtube/3blue1brown/rss.xml", limit: 1 },
    }),
  )
  expect(content((await again.json()) as JsonRpcResponse).path).toBe(feed.path)
  const handle = await post(
    Server.mcp(engine, { baseUrl: "https://example.com/rss/" }),
    rpc(3, "tools/call", {
      name: "read_feed",
      arguments: { link_or_path: "youtube/@3blue1brown", limit: 1 },
    }),
  )
  expect(content((await handle.json()) as JsonRpcResponse).path).toBe("youtube/3blue1brown")
})

test("Notifications and responses get 202, batches get an array", async () => {
  const serve = Server.mcp(Engine.create({ store: Store.memory(), plugins: testPlugins }))
  const notified = await post(serve, { jsonrpc: "2.0", method: "notifications/initialized" })
  expect(notified.status).toBe(202)
  expect(await notified.text()).toBe("")
  expect((await post(serve, { jsonrpc: "2.0", id: 9, result: {} })).status).toBe(202)
  const batch = await post(serve, [
    rpc(1, "ping"),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    rpc(2, "nope"),
  ])
  expect(await batch.json()).toEqual([
    { jsonrpc: "2.0", id: 1, result: {} },
    { jsonrpc: "2.0", id: 2, error: { code: -32601, message: "Method not found" } },
  ])
  expect(
    (await post(serve, [{ jsonrpc: "2.0", method: "notifications/initialized" }])).status,
  ).toBe(202)
  expect((await (await post(serve, [])).json()).error.code).toBe(-32600)
})

test("Server.mcp() refuses GET, bad JSON, unknown origins and protocol versions", async () => {
  const serve = Server.mcp(Engine.create({ store: Store.memory(), plugins: testPlugins }), {
    origins: ["https://app.example"],
  })
  const got = await serve(new Request("https://feeds.example/mcp"))
  expect(got.status).toBe(405)
  expect(got.headers.get("allow")).toBe("POST")
  const parse = await post(serve, "{")
  expect(parse.status).toBe(400)
  expect(await parse.json()).toEqual({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32700, message: "Parse error" },
  })
  expect((await post(serve, rpc(1, "ping"), { origin: "https://evil.example" })).status).toBe(403)
  expect((await post(serve, rpc(1, "ping"), { origin: "https://app.example" })).status).toBe(200)
  const old = await post(serve, rpc(1, "ping"), { "mcp-protocol-version": "2024-11-05" })
  expect(old.status).toBe(400)
  const current = await post(serve, rpc(1, "ping"), { "mcp-protocol-version": "2025-03-26" })
  expect(current.status).toBe(200)
})

test("beforeCall and beforeCreate get each request, and their errors answer the call", async () => {
  const calls: string[] = []
  let created = 0
  const serve = Server.mcp(Engine.create({ store: Store.memory(), plugins: testPlugins }), {
    beforeCall: (request, tool) => {
      calls.push(`${request.headers.get("x-ip")} ${tool}`)
      if (request.headers.get("x-ip") === "busy")
        throw new RateLimited({ message: "Too many requests", retryAfter: 60_000 })
    },
    beforeCreate: () => {
      created++
    },
  })
  const read = (ip: string, path: string) =>
    post(serve, rpc(1, "tools/call", { name: "read_feed", arguments: { link_or_path: path } }), {
      "x-ip": ip,
    }).then(async (response) => (await response.json()) as JsonRpcResponse)
  expect(content(await read("one", "test/one")).path).toBe("test/one")
  expect(content(await read("one", "test/one")).path).toBe("test/one")
  expect(created).toBe(1)
  expect((await read("busy", "test/two")).result).toEqual({
    content: [{ type: "text", text: "Too many requests" }],
    isError: true,
  })
  expect(created).toBe(1)
  expect(calls).toEqual(["one read_feed", "one read_feed", "busy read_feed"])
})

test("The Effect Server.mcp() refuses new sources when beforeCreate fails", async () => {
  const engine = Effectful.Engine.create({ store: Store.memory(), plugins: testPlugins })
  const serve = Effectful.Server.mcp(engine, {
    beforeCreate: () =>
      Effect.fail(new Effectful.Unavailable({ message: "New feeds are paused." })),
  })
  const response = await Effect.runPromise(
    serve(
      new Request("https://feeds.example/mcp", {
        method: "POST",
        body: JSON.stringify(
          rpc(1, "tools/call", { name: "read_feed", arguments: { link_or_path: "test/one" } }),
        ),
      }),
    ),
  )
  expect(((await response.json()) as JsonRpcResponse).result).toEqual({
    content: [{ type: "text", text: "New feeds are paused." }],
    isError: true,
  })
})
