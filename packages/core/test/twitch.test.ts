import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { memoryStore } from "../src/store-core.ts"
import { twitchAPI } from "../src/twitch.ts"
import { fakeHttp, reply } from "./fixtures.ts"

const login = "shroud"
const userId = "37402112"
const user = {
  id: userId,
  login,
  display_name: "shroud",
  profile_image_url: "https://static-cdn.jtvnw.net/jtv_user_pictures/shroud-profile_image.png",
}
interface Video {
  readonly id: string
  readonly user_name: string
  readonly title: string
  readonly description: string
  readonly created_at: string
  readonly published_at: string | null
  readonly url: string
  readonly thumbnail_url: string
  readonly type: string
  readonly duration: string
  readonly language?: string
}
const archive: Video = {
  id: "987654321",
  user_name: "shroud",
  title: "Launch stream",
  description: "Day one",
  created_at: "2026-11-01T09:50:00Z",
  published_at: "2026-11-01T10:00:00Z",
  url: "https://www.twitch.tv/videos/987654321",
  thumbnail_url: "https://static-cdn.jtvnw.net/cf_vods/thumb-%{width}x%{height}.jpg",
  type: "archive",
  duration: "6h26m14s",
  language: "en",
}
const highlight: Video = {
  ...archive,
  id: "11223344",
  title: "Best of the week",
  description: "",
  published_at: "2026-11-02T10:00:00Z",
  url: "https://www.twitch.tv/videos/11223344",
  type: "highlight",
  duration: "26m14s",
}
// Twitch leaves published_at empty for some videos, such as ones it hasn't published yet.
const unpublished: Video = {
  ...archive,
  id: "55667788",
  title: "Still processing",
  created_at: "2026-10-30T10:00:00Z",
  published_at: null,
  url: "https://www.twitch.tv/videos/55667788",
}
const clip = {
  id: "NicePlay",
  url: "https://clips.twitch.tv/NicePlay",
  broadcaster_name: "shroud",
  creator_name: "viewer",
  title: "Nice play",
  created_at: "2026-11-03T10:00:00Z",
  thumbnail_url: "https://clips-media-assets2.twitch.tv/NicePlay-preview-480x272.jpg",
  duration: 30,
  // Twitch's word for a language it doesn't list.
  language: "other",
}

function fixture(
  options: Parameters<typeof twitchAPI>[0] = { clientId: "id", clientSecret: "secret" },
  videos: readonly Video[] = [archive],
) {
  const state = { tokens: 0, expire: false }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.host === "id.twitch.tv") {
      expect(request.body).toBe("client_id=id&client_secret=secret&grant_type=client_credentials")
      expect(request.headers["content-type"]).toBe("application/x-www-form-urlencoded")
      return reply(JSON.stringify({ access_token: `token${++state.tokens}`, expires_in: 3600 }))
    }
    expect(url.host).toBe("api.twitch.tv")
    expect(request.headers["client-id"]).toBe("id")
    if (state.expire) {
      state.expire = false
      return reply("", 401)
    }
    expect(request.headers.authorization).toBe(`Bearer token${state.tokens}`)
    if (url.pathname === "/helix/users") {
      const found = url.searchParams.get("login") === login ? [user] : []
      return reply(JSON.stringify({ data: found }))
    }
    if (url.pathname === "/helix/videos") {
      const type = url.searchParams.get("type")
      expect(url.searchParams.get("user_id")).toBe(userId)
      return reply(JSON.stringify({ data: type === "highlight" ? [highlight] : videos }))
    }
    if (url.pathname === "/helix/clips") {
      expect(url.searchParams.get("broadcaster_id")).toBe(userId)
      return reply(JSON.stringify({ data: [clip] }))
    }
    return undefined
  })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [twitchAPI(options), rss()],
  })
  return { state, engine, requests }
}

test("Twitch links map to feed paths without network access", () => {
  const provider = twitchAPI({ clientId: "id", clientSecret: "secret" }).providers[0]
  const ref = (link: string) => provider.ref(new URL(link))
  expect(ref("https://www.twitch.tv/Shroud/videos")).toBe("shroud")
  expect(ref("https://twitch.tv/shroud?filter=archives")).toBe("shroud")
  expect(ref("https://www.twitch.tv/directory")).toBeUndefined()
  expect(ref("https://www.twitch.tv/videos/123")).toBeUndefined()
  expect(provider.url("Shroud")?.href).toBe("https://www.twitch.tv/shroud")
  expect(provider.url("not a login!")).toBeUndefined()
})

test("Feeds list a channel's past broadcasts with their duration and thumbnail", async () => {
  const { engine, state } = fixture()
  expect(await Effect.runPromise(engine.locate("https://www.twitch.tv/shroud/videos"))).toBe(
    `twitch/${login}`,
  )
  const source = await Effect.runPromise(engine.open("twitch", login))
  expect(source).toMatchObject({
    name: "shroud",
    image: user.profile_image_url,
    url: "https://www.twitch.tv/shroud",
  })
  expect(source.feed).toEqual([
    expect.objectContaining({
      key: `twitch:${archive.id}`,
      url: archive.url,
      title: "Launch stream",
      author: "shroud",
      publishedAt: Date.UTC(2026, 10, 1, 10),
      duration: 23_174_000,
      image: "https://static-cdn.jtvnw.net/cf_vods/thumb-640x360.jpg",
      kind: "broadcast",
      language: "en",
    }),
  ])
  expect(state.tokens).toBe(1)
})

test("Highlights and clips are included when asked, newest first", async () => {
  const { engine, requests, state } = fixture({
    clientId: "id",
    clientSecret: "secret",
    include: ["highlights", "clips"],
  })
  const source = await Effect.runPromise(engine.open("twitch", login))
  expect(source.feed?.map((entry) => [entry.kind, entry.key])).toEqual([
    ["clip", "twitch:clip:NicePlay"],
    ["highlight", `twitch:${highlight.id}`],
    ["broadcast", `twitch:${archive.id}`],
  ])
  expect(source.feed?.[0]).toMatchObject({
    duration: 30_000,
    description: "Clip by viewer",
    image: "https://clips-media-assets2.twitch.tv/NicePlay-preview-480x272.jpg",
  })
  expect(source.feed?.[0]?.language).toBeUndefined()
  expect(requests.filter((request) => request.includes("/helix/videos"))).toHaveLength(2)
  expect(requests.filter((request) => request.includes("/helix/clips"))).toHaveLength(1)
  // The requests above share one token.
  expect(state.tokens).toBe(1)
})

test("Videos without a published date fall back to when they were created", async () => {
  const { engine } = fixture(undefined, [unpublished])
  const source = await Effect.runPromise(engine.open("twitch", login))
  expect(source.feed).toEqual([
    expect.objectContaining({
      key: `twitch:${unpublished.id}`,
      title: "Still processing",
      publishedAt: Date.UTC(2026, 9, 30, 10),
    }),
  ])
})

test("A rejected token is replaced once", async () => {
  const { engine, state } = fixture()
  const source = await Effect.runPromise(engine.open("twitch", login))
  state.expire = true
  await Effect.runPromise(engine.refresh(source))
  expect(state.tokens).toBe(2)
})

test("Unknown channels are not found", async () => {
  const { engine } = fixture()
  const error = await Effect.runPromise(Effect.flip(engine.open("twitch", "nobody")))
  expect(error._tag).toBe("NotFound")
})

test("Twitch needs a client ID and secret", () => {
  expect(() => twitchAPI({ clientId: "", clientSecret: "" })).toThrow()
})

test("A broken token endpoint is an upstream error, not bad credentials", async () => {
  const { http } = fakeHttp((url) =>
    url.host === "id.twitch.tv" ? reply(JSON.stringify({ message: "boom" }), 500) : undefined,
  )
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [twitchAPI({ clientId: "id", clientSecret: "secret" }), rss()],
  })
  const error = await Effect.runPromise(Effect.flip(engine.open("twitch", login)))
  expect(error._tag).toBe("UpstreamError")
})
