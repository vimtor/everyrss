import { expect, test } from "bun:test"
import { Engine, Format, Plugin, Store } from "../src/index.ts"
import type { Item } from "../src/index.ts"
import { createMcpServer, serve } from "../src/mcp.ts"
import type { JsonRpcResponse } from "../src/mcp.ts"
import { item } from "./fixtures.ts"

function setup() {
  const feeds = new Map<string, readonly Item[]>([
    ["one", [item("a", 1000, { title: "A", duration: 60_000 }), item("b", 2000, { title: "B" })]],
    ["two", [item("b", 2000, { title: "B" }), item("c", 3000, { title: "C" })]],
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
  const engine = Engine.create({
    store: Store.memory(),
    plugins: [plugin, Format.rss(), Format.json(), Format.matter()],
  })
  const server = createMcpServer(engine)
  const request = (method: string, params?: unknown) =>
    server.request({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) })
  const call = (name: string, args: Record<string, unknown>) =>
    request("tools/call", { name, arguments: args })
  const content = (response: JsonRpcResponse | null) => {
    const result = response?.result as { content: { text: string }[] } | undefined
    return JSON.parse(result?.content[0]?.text ?? "null") as Record<string, unknown>
  }
  return { server, request, call, content }
}

test("The MCP server initializes, lists its tools and answers ping", async () => {
  const { server, request } = setup()
  const initialized = await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  })
  expect(initialized?.result).toEqual({
    protocolVersion: "2024-11-05",
    capabilities: { tools: {} },
    serverInfo: { name: "everyrss", version: "0.5.1" },
  })
  expect(initialized?.id).toBe(1)
  expect(await server.request({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull()
  const list = await request("tools/list")
  const listed = (list?.result as { tools: { name: string }[] } | undefined)?.tools ?? []
  expect(listed.map((tool) => tool.name)).toEqual(["find_feed", "read_feed", "merge"])
  expect((await request("ping"))?.result).toEqual({})
})

test("find_feed returns the feed path and a URL for every format", async () => {
  const { call, content } = setup()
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
  const { call, content } = setup()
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

test("merge combines several feeds and drops duplicate items", async () => {
  const { call, content } = setup()
  const feed = content(
    await call("merge", { links: ["https://test.example/one", "test/two"], limit: 2 }),
  )
  expect(feed).toEqual({
    title: "everyrss",
    items: [
      {
        title: "C",
        link: "https://example.com/c",
        date: "1970-01-01T00:00:03.000Z",
        description: "",
      },
      {
        title: "B",
        link: "https://example.com/b",
        date: "1970-01-01T00:00:02.000Z",
        description: "",
      },
    ],
  })
})

test("Tool failures are isError results, and protocol mistakes are JSON-RPC errors", async () => {
  const { server, call, request } = setup()
  const failed = await call("read_feed", { link_or_path: "https://elsewhere.example/one" })
  expect(failed?.result).toMatchObject({
    content: [{ type: "text", text: "No provider supports this URL" }],
    isError: true,
  })
  expect((await call("nope", {}))?.error?.code).toBe(-32602)
  expect((await call("find_feed", {}))?.error?.code).toBe(-32602)
  expect((await request("nope"))?.error?.code).toBe(-32601)
  expect(JSON.parse((await server.handleLine("{")) ?? "null").error.code).toBe(-32700)
  expect(await server.request({ jsonrpc: "2.0", method: "nope" })).toBeNull()
})

test("The stdio transport answers one line per request and ignores notifications", async () => {
  const { server } = setup()
  const input = (async function* () {
    yield '{"jsonrpc":"2.0","id":1,"method":"pi'
    yield 'ng"}\r\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n'
  })()
  const lines: string[] = []
  await serve(server, input, { write: (chunk) => void lines.push(chunk) })
  expect(lines).toEqual(['{"jsonrpc":"2.0","id":1,"result":{}}\n'])
})
