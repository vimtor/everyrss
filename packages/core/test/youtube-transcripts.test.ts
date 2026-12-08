import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import * as Effectful from "../src/effect/index.ts"
import { rss } from "../src/formats.ts"
import * as EveryRSS from "../src/index.ts"
import { definePlugin } from "../src/plugin-core.ts"
import type { Provider } from "../src/plugin-core.ts"
import { memoryStore } from "../src/store-core.ts"
import { transcripts, youtubeRSS } from "../src/youtube.ts"
import {
  channelId,
  channelPage,
  fakeHttp,
  item,
  legacyTranscriptPanel,
  playlist,
  reply,
  transcriptPage,
  transcriptPanel,
  transcriptVideo,
} from "./fixtures.ts"

const segments = [
  {
    timestamp: "0:04",
    text: "This is a 3. It's sloppily written and rendered at an extremely low resolution of 28x28 pixels, but your brain has no trouble recognizing it as a 3.",
  },
  {
    timestamp: "0:04",
    text: "And let's think about what kind of math you would need to write a program that can take an image like this and produce the number 3 as an output.",
  },
  { timestamp: "1:02", text: "And this is a 2." },
]

function setup(
  options: { readonly page?: string; readonly panel?: string; readonly panelStatus?: number } = {},
) {
  const bodies: string[] = []
  const { http, requests } = fakeHttp((url, request) => {
    if (url.pathname === `/channel/${channelId}`) return reply(channelPage)
    if (url.pathname === "/feeds/videos.xml")
      return reply(playlist([{ id: transcriptVideo, day: 1 }]))
    if (url.pathname === "/watch") return reply(options.page ?? transcriptPage())
    if (url.pathname === "/youtubei/v1/get_panel") {
      bodies.push(request.body ?? "")
      return reply(options.panel ?? transcriptPanel(segments), options.panelStatus ?? 200)
    }
    return undefined
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [youtubeRSS({ lists: ["videos"] }), transcripts(), rss()],
  })
  return { bodies, engine, requests }
}

const transcriptRequests = (requests: readonly string[]) =>
  requests.filter((request) => request.includes("/watch?v=") || request.includes("get_panel"))

test("transcripts adds a video's own captions to its content", async () => {
  const { bodies, engine } = setup()
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  const description = source.feed?.[0]?.description ?? ""
  expect(description).toContain("Second paragraph\n\nTranscript\n0:04 This is a 3.")
  // Segments gather into one line until it reads like a paragraph, then the timestamp restarts.
  expect(description).toContain("produce the number 3 as an output.\n1:02 And this is a 2.")
  // Chapters in the panel are not transcript text.
  expect(description).not.toContain("Chapter 1")
  expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({
    panelId: "PAmodern_transcript_view",
    params: "qgkPCgthaXJjQXJ1dm5LaxgB",
    context: { client: { clientName: "WEB", clientVersion: "2.20261203.03.00", hl: "en" } },
  })
})

test("transcripts picks the video's language when the page names no default track", async () => {
  const { bodies, engine } = setup({
    page: transcriptPage({
      tracks: [{ language: "es" }, { language: "en", kind: "asr" }],
      defaultTrack: null,
    }),
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.description).toContain("Transcript")
  // The auto-generated track's language is the video's own, unlike the manual translation.
  expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({ context: { client: { hl: "en" } } })
})

test("transcripts asks for the video's language, not the page's default translation", async () => {
  const { bodies, engine } = setup({
    page: transcriptPage({
      // The page names the English translation by default, as it does for a page read in English.
      tracks: [{ language: "en" }, { language: "es" }, { language: "es", kind: "asr" }],
      defaultTrack: 0,
    }),
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.description).toContain("Transcript")
  expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({ context: { client: { hl: "es" } } })
})

test("transcripts falls back to auto-generated captions", async () => {
  const { bodies, engine } = setup({
    page: transcriptPage({ tracks: [{ language: "en", kind: "asr" }], defaultTrack: 0 }),
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.description).toContain("Transcript")
  expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({ context: { client: { hl: "en" } } })
})

test("Videos without captions are left as they were without asking for a panel", async () => {
  const { engine, requests } = setup({ page: transcriptPage({ tracks: [] }) })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.description).toContain("First line")
  expect(source.feed?.[0]?.description).not.toContain("Transcript")
  expect(requests.filter((request) => request.includes("get_panel"))).toHaveLength(0)
})

test("A failing transcript leaves the video as it was without failing the feed", async () => {
  const { engine } = setup({ panelStatus: 500 })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.description).not.toContain("Transcript")
})

test("A transcript is fetched once per video and kept for later refreshes", async () => {
  const { engine, requests } = setup()
  let source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(transcriptRequests(requests)).toHaveLength(2)
  source = await Effect.runPromise(engine.refresh(source))
  expect(source.feed?.[0]?.description).toContain("Transcript")
  expect(transcriptRequests(requests)).toHaveLength(2)
})

test("transcripts reads the segment shape older panels answered with", async () => {
  const { engine } = setup({
    panel: legacyTranscriptPanel([{ timestamp: "0:04", text: "Legacy segment text." }]),
  })
  const source = await Effect.runPromise(engine.open("youtube", channelId))
  expect(source.feed?.[0]?.description).toContain("Transcript\n0:04 Legacy segment text.")
})

test("transcripts leaves items from other providers alone", async () => {
  const provider: Provider = {
    id: "test",
    matches: (url) => url.hostname === "test.example",
    ref: (url) => url.pathname.slice(1),
    url: (ref) => new URL(`https://test.example/${ref}`),
    resolve: (url) => Effect.succeed({ key: "one", url: url.href, name: "Test", image: null }),
    fetch: () =>
      Effect.succeed({
        items: [item("test:one", 1, { metadata: { youtube: { videoId: transcriptVideo } } })],
      }),
  }
  const { http, requests } = fakeHttp(() => undefined)
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [definePlugin({ id: "test", providers: [provider] }), transcripts(), rss()],
  })
  const source = await Effect.runPromise(engine.open("test", "one"))
  expect(source.feed?.[0]?.description).toBe("")
  expect(requests).toEqual([])
})

test("transcripts is the same step from both entry points", () => {
  expect(EveryRSS.YouTube.transcripts).toBe(transcripts)
  expect(Effectful.YouTube.transcripts).toBe(transcripts)
})
