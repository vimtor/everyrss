import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { FeedDocument, FeedLink, JsonObject, UrlInfo } from "@feedbrew/core"
import { connection, readConfig, writeConfig } from "../src/config.ts"

const directories: string[] = []
const servers: ReturnType<typeof Bun.serve>[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true)
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "feedbrew-cli-"))
  directories.push(path)
  return path
}

async function invoke(home: string, args: string[], overrides?: Readonly<Record<string, string>>) {
  const env = Object.fromEntries(
    Object.entries({ ...Bun.env, XDG_CONFIG_HOME: home }).filter(
      ([key]) =>
        ![
          "FEEDBREW_URL",
          "FEEDBREW_API_KEY",
          "FEEDBREW_API_KEY_HEADER",
          "FEEDBREW_API_KEY_SCHEME",
        ].includes(key),
    ),
  )
  const process = Bun.spawn(
    [Bun.which("bun")!, new URL("../src/index.ts", import.meta.url).pathname, ...args],
    {
      env: { ...env, ...overrides },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ])
  return { stdout, stderr, code }
}

test("config persists privately, environment overrides it, malformed credentials stay out of errors", async () => {
  const path = join(await directory(), "feedbrew", "config.json")
  expect(await readConfig(path)).toBeUndefined()
  await writeConfig({ url: "http://localhost:8787/", apiKey: "saved-token" }, path)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect(await connection({}, path)).toEqual({
    url: "http://localhost:8787",
    apiKey: "saved-token",
  })
  expect(
    await connection(
      { FEEDBREW_URL: "https://feeds.example.com", FEEDBREW_API_KEY: "override" },
      path,
    ),
  ).toEqual({ url: "https://feeds.example.com", apiKey: "override" })
  await writeConfig({ url: "http://localhost:8789", apiKey: "replacement" }, path)
  expect((await readConfig(path))?.apiKey).toBe("replacement")
  await writeFile(path, '{"apiKey":"sensitive-value"')
  await expect(readConfig(path)).rejects.toMatchObject({ code: "INVALID_CONFIG" })
  await expect(readConfig(path)).rejects.not.toThrow("sensitive-value")
  await expect(
    connection({ FEEDBREW_PASSWORD: "legacy" }, join(await directory(), "missing")),
  ).rejects.toMatchObject({ code: "NOT_AUTHENTICATED" })
})

test("commands share saved API-key auth, traverse feed pages, and preserve URL arguments", async () => {
  const requests: { method: string; path: string; authorization: string | null }[] = []
  const first = {
    id: "a",
    title: "Channel",
    formats: [{ format: "feed.json", path: "/f/a/feed.json" }],
  }
  const second = {
    id: "youtube",
    title: "YouTube",
    formats: [{ format: "feed.json", path: "/f/youtube/feed.json" }],
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      requests.push({
        method: request.method,
        path: url.pathname,
        authorization: request.headers.get("authorization"),
      })
      if (url.pathname === "/openapi.json")
        return Response.json({
          openapi: "3.1.0",
          info: { title: "Fixture", version: "1" },
          paths: {
            "/api/feeds": {
              get: { operationId: "listFeeds", responses: { "200": { description: "Feeds" } } },
            },
          },
        })
      if (url.pathname === "/api/urls" && request.method === "POST") {
        const body = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }))(
          await request.json(),
        )
        return Response.json({ id: "a", url: body.url, feeds: [first] })
      }
      if (request.method === "DELETE") return new Response(null, { status: 204 })
      if (url.pathname === "/api/feeds")
        return Response.json(
          url.searchParams.has("after")
            ? { items: [second], next: null }
            : { items: [first], next: "a" },
        )
      if (url.pathname === "/f/a/feed.json")
        return Response.json({
          id: "a",
          title: "Channel",
          description: "Latest",
          link: "https://example.com",
          items: [],
        })
      return Response.json({ message: "Not found" }, { status: 404 })
    },
  })
  servers.push(server)
  const home = await directory()
  await writeConfig(
    { url: server.url.toString(), apiKey: "saved-token" },
    join(home, "feedbrew", "config.json"),
  )
  const add = await invoke(home, ["add", "https://www.youtube.com/@channel", "--json"])
  expect(add.code).toBe(0)
  expect(Schema.decodeSync(Schema.fromJsonString(UrlInfo))(add.stdout).url).toBe(
    "https://www.youtube.com/@channel",
  )
  const list = await invoke(home, ["list", "--json"])
  expect(list.code).toBe(0)
  expect(
    Schema.decodeSync(Schema.fromJsonString(Schema.Struct({ feeds: Schema.Array(FeedLink) })))(
      list.stdout,
    ).feeds,
  ).toEqual([first, second])
  const get = await invoke(home, ["get", "a", "--limit", "1"])
  expect(get.code).toBe(0)
  expect(Schema.decodeSync(Schema.fromJsonString(FeedDocument))(get.stdout).id).toBe("a")
  expect((await invoke(home, ["get", "a", "--format", "yaml"])).stdout).toContain("title: Channel")
  expect(
    (await invoke(home, ["remove", "https://www.youtube.com/@channel?x=1", "--json"])).code,
  ).toBe(0)
  expect(requests).toContainEqual({
    method: "DELETE",
    path: "/api/urls/https%3A%2F%2Fwww.youtube.com%2F%40channel%3Fx%3D1",
    authorization: "Bearer saved-token",
  })
  expect((await invoke(home, ["api", "listFeeds", "--json"])).code).toBe(0)
  expect((await invoke(home, ["--format", "json", "api", "listFeeds"])).code).toBe(0)
  expect((await invoke(home, ["request", "api/feeds", "--json"])).code).toBe(0)
  expect(requests.every((request) => request.authorization === "Bearer saved-token")).toBe(true)
  expect((await invoke(home, ["get", "a", "--limit", "0", "--json"])).code).toBe(1)
}, 15_000)

test("noninteractive auth verifies and saves tokens, failed auth preserves config", async () => {
  const requests: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(request.url)
      if (request.headers.get("authorization") !== "Bearer script-token")
        return Response.json({ message: "Invalid credentials" }, { status: 401 })
      return Response.json({ items: [], next: null })
    },
  })
  servers.push(server)
  const home = await directory()
  const path = join(home, "feedbrew", "config.json")
  const url = server.url.toString().replace(/\/$/, "")
  const auth = await invoke(
    home,
    ["auth", "script-token", "--base-url", url, "--json", "--full-output"],
    {
      FEEDBREW_URL: "http://127.0.0.1:1",
    },
  )
  expect(auth.code).toBe(0)
  expect(auth.stdout).not.toContain("script-token")
  expect(auth.stderr).toBe("")
  expect(await readConfig(path)).toEqual({ url, apiKey: "script-token" })
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect(requests).toEqual([`${url}/api/urls?limit=1`])
  const invalid = await invoke(home, ["auth", "incorrect-token", "--base-url", url, "--json"])
  expect(invalid.code).toBe(1)
  expect(invalid.stdout).not.toContain("incorrect-token")
  expect(Schema.decodeSync(Schema.fromJsonString(JsonObject))(invalid.stdout).code).toBe("HTTP_401")
  expect(await readConfig(path)).toEqual({ url, apiKey: "script-token" })
  const invalidUrl = await invoke(home, [
    "auth",
    "script-token",
    "--base-url",
    "not-a-url",
    "--json",
  ])
  expect(invalidUrl.code).toBe(1)
  expect(requests).toHaveLength(2)
  const freshHome = await directory()
  const tokenOnly = await invoke(freshHome, ["auth", "script-token", "--json"], {
    FEEDBREW_URL: url,
  })
  expect(tokenOnly.code).toBe(0)
  expect(tokenOnly.stderr).toBe("")
  expect(await readConfig(join(freshHome, "feedbrew", "config.json"))).toEqual({
    url,
    apiKey: "script-token",
  })
  const savedUrl = await invoke(home, ["auth", "script-token", "--json"])
  expect(savedUrl.code).toBe(0)
  expect(Schema.decodeSync(Schema.fromJsonString(JsonObject))(savedUrl.stdout).url).toBe(url)
  await writeConfig({ url: "http://127.0.0.1:1", apiKey: "script-token" }, path)
  const envOverride = await invoke(home, ["auth", "script-token", "--json"], { FEEDBREW_URL: url })
  expect(envOverride.code).toBe(0)
  expect((await readConfig(path))?.url).toBe(url)
  await writeFile(path, "invalid JSON")
  const repaired = await invoke(home, ["auth", "script-token", "--base-url", url, "--json"])
  expect(repaired.code).toBe(0)
  expect(await readConfig(path)).toEqual({ url, apiKey: "script-token" })
}, 15_000)

test("offline help works without config and noninteractive auth requires a token", async () => {
  const home = await directory()
  const help = await invoke(home, ["--help"])
  expect(help.code).toBe(0)
  expect(help.stdout).toContain("auth")
  const list = await invoke(home, ["list", "--json"])
  expect(list.code).toBe(1)
  expect(Schema.decodeSync(Schema.fromJsonString(JsonObject))(list.stdout).code).toBe(
    "NOT_AUTHENTICATED",
  )
  const auth = await invoke(home, ["auth", "--json"])
  expect(auth.code).toBe(1)
  expect(Schema.decodeSync(Schema.fromJsonString(JsonObject))(auth.stdout).code).toBe(
    "TOKEN_REQUIRED",
  )
  expect(await readConfig(join(home, "feedbrew", "config.json"))).toBeUndefined()
})
