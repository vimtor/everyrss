import { expect, test } from "bun:test"
import { main } from "../src/cli.ts"
import { Engine, Store } from "../src/index.ts"
import { localPlugins } from "../src/local.ts"

test("everyrss --help prints its usage", async () => {
  for (const flag of ["--help", "-h"]) {
    const result = await main([flag], {})
    expect(result.code).toBe(0)
    expect(result.output).toStartWith("Usage: everyrss <url>")
    expect(result.output).not.toContain("mcp")
  }
  expect((await main([], {})).code).toBe(1)
})

test("A local run reads every built-in provider and format", async () => {
  const engine = Engine.create({
    store: Store.memory(),
    plugins: localPlugins({
      SPOTIFY_CLIENT_ID: "id",
      SPOTIFY_CLIENT_SECRET: "secret",
      TWITCH_CLIENT_ID: "id",
      TWITCH_CLIENT_SECRET: "secret",
    }),
    fetch: () => Promise.reject(new Error("No network in tests")),
  })
  expect([...engine.formats].sort()).toEqual(
    ["atom.xml", "calendar.ics", "feed.json", "feed.md", "matter.xml", "rss.xml"].sort(),
  )
  const paths = await Promise.all(
    [
      "https://www.youtube.com/@3blue1brown",
      "https://www.youtube.com/playlist?list=PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab",
      "https://open.spotify.com/show/2IqXAVFR4e0Bmyjsdc8QzF",
      "https://podcasts.apple.com/us/podcast/the-daily/id1200361736",
      "https://www.twitch.tv/shroud",
    ].map((link) => engine.locate(link)),
  )
  expect(paths).toEqual([
    "youtube/3blue1brown",
    "youtube/PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab",
    "spotify/2IqXAVFR4e0Bmyjsdc8QzF",
    "apple/1200361736",
    "twitch/shroud",
  ])
})

test("Twitch is left out without its credentials", async () => {
  const engine = Engine.create({
    store: Store.memory(),
    plugins: localPlugins({}),
    fetch: () => Promise.reject(new Error("No network in tests")),
  })
  await expect(engine.locate("https://www.twitch.tv/shroud")).rejects.toThrow(
    "No provider supports this URL",
  )
})
