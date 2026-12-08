import { expect, test } from "bun:test"
import { main } from "../src/cli.ts"

/** A fetch that answers from routes by URL and records what it was asked for. */
function server(routes: Record<string, () => Response>) {
  const requests: string[] = []
  const fetch = (input: string, init?: RequestInit) => {
    requests.push(`${new Headers(init?.headers).get("accept") ?? "*/*"} ${input}`)
    const route = routes[input]
    return route ? Promise.resolve(route()) : Promise.resolve(new Response("", { status: 404 }))
  }
  return { fetch, requests }
}

const rss = '<?xml version="1.0"?><rss version="2.0"></rss>'

test("A link prints its feed from everyrss.com", async () => {
  const { fetch, requests } = server({
    "https://everyrss.com/?url=https%3A%2F%2Fyoutube.com%2F%40mkbhd": () =>
      Response.json({ path: "youtube/mkbhd" }),
    "https://everyrss.com/youtube/mkbhd/rss.xml": () => new Response(rss),
  })
  expect(await main(["youtube.com/@mkbhd"], {}, fetch)).toEqual({ output: `${rss}\n`, code: 0 })
  expect(requests).toEqual([
    "application/json https://everyrss.com/?url=https%3A%2F%2Fyoutube.com%2F%40mkbhd",
    "*/* https://everyrss.com/youtube/mkbhd/rss.xml",
  ])
})

test("The format and filters go to the feed's URL", async () => {
  const { fetch, requests } = server({
    "https://feeds.example/?url=https%3A%2F%2Fopen.spotify.com%2Fshow%2Fabc": () =>
      Response.json({ path: "spotify/abc" }),
    "https://feeds.example/spotify/abc/feed.json?include=ai%2Cmath&exclude=ads&min=10m&max=1h&since=7d&order=oldest&limit=3":
      () => new Response("{}\n"),
  })
  const result = await main(
    [
      "https://open.spotify.com/show/abc",
      "--format",
      "feed.json",
      "--include",
      "ai,math",
      "--exclude",
      "ads",
      "--min",
      "10m",
      "--max",
      "1h",
      "--since",
      "7d",
      "--order",
      "oldest",
      "--limit",
      "3",
    ],
    { EVERYRSS_URL: "https://feeds.example/" },
    fetch,
  )
  expect(result).toEqual({ output: "{}\n", code: 0 })
  expect(requests).toHaveLength(2)
})

test("--server wins over EVERYRSS_URL, and a redirect gives the feed's path", async () => {
  const { fetch } = server({
    "https://mine.example/feeds/?url=https%3A%2F%2Fyoutube.com%2F%40mkbhd": () =>
      new Response(null, { status: 302, headers: { location: "/feeds/youtube/mkbhd" } }),
    "https://mine.example/feeds/youtube/mkbhd/atom.xml": () => new Response("<feed/>"),
  })
  const result = await main(
    ["youtube.com/@mkbhd", "--format", "atom.xml", "--server", "https://mine.example/feeds"],
    { EVERYRSS_URL: "https://everyrss.com" },
    fetch,
  )
  expect(result).toEqual({ output: "<feed/>\n", code: 0 })
})

test("Errors print the server's message", async () => {
  const locate = "https://everyrss.com/?url=https%3A%2F%2Fexample.com%2Fx"
  const unsupported = server({
    [locate]: () => Response.json({ error: "No provider supports this URL" }, { status: 404 }),
  })
  expect(await main(["example.com/x"], {}, unsupported.fetch)).toEqual({
    output: "everyrss: No provider supports this URL\n",
    code: 1,
  })
  const missing = server({
    [locate]: () => Response.json({ path: "youtube/x" }),
    "https://everyrss.com/youtube/x/rss.xml": () =>
      new Response("Channel not found on YouTube", { status: 404 }),
  })
  expect((await main(["example.com/x"], {}, missing.fetch)).output).toBe(
    "everyrss: Channel not found on YouTube\n",
  )
  const limited = server({
    [locate]: () => Response.json({ path: "youtube/x" }),
    "https://everyrss.com/youtube/x/rss.xml": () =>
      new Response("Too many new feeds; try again in a minute", {
        status: 429,
        headers: { "retry-after": "60" },
      }),
  })
  expect((await main(["example.com/x"], {}, limited.fetch)).output).toBe(
    "everyrss: Too many new feeds; try again in a minute (retry in 60 seconds)\n",
  )
  const paused = server({
    [locate]: () => Response.json({ error: "New feeds are paused." }, { status: 503 }),
  })
  expect(await main(["example.com/x"], {}, paused.fetch)).toEqual({
    output: "everyrss: New feeds are paused.\n",
    code: 1,
  })
})

test("A network error says which server it couldn't reach", async () => {
  const result = await main(["youtube.com/@mkbhd"], {}, () =>
    Promise.reject(new TypeError("fetch failed")),
  )
  expect(result.code).toBe(1)
  expect(result.output).toStartWith("everyrss: couldn't reach https://everyrss.com (fetch failed).")
})

test("The CLI takes exactly one link", async () => {
  const fetch = () => Promise.reject(new Error("No network in tests"))
  expect(await main(["youtube.com/@a", "youtube.com/@b"], {}, fetch)).toEqual({
    output: "everyrss: give one link at a time, not 2\n",
    code: 1,
  })
  expect((await main([], {}, fetch)).code).toBe(1)
  for (const flag of ["--help", "-h"]) {
    const result = await main([flag], {}, fetch)
    expect(result.code).toBe(0)
    expect(result.output).toStartWith("Usage: everyrss <link> [options]\n")
    expect(result.output).not.toContain("mcp")
  }
  const unknown = await main(["youtube.com/@a", "--shorts"], {}, fetch)
  expect(unknown.code).toBe(1)
  expect(unknown.output).toContain("--shorts")
})
