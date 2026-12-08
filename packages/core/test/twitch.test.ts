import { expect, test } from "bun:test"
import { Effect } from "effect"
import { createEngine } from "../src/engine.ts"
import { rss } from "../src/formats.ts"
import { memoryStore } from "../src/store-core.ts"
import { twitchAPI, twitchGQL } from "../src/twitch.ts"
import { fallback } from "../src/utils.ts"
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

test("Refused credentials are unavailable, not a missing channel, so a fallback moves on", async () => {
  // What Twitch answers an unknown client ID, and a wrong secret.
  for (const [status, message] of [
    [400, "invalid client"],
    [403, "invalid client secret"],
  ] as const) {
    const { http } = fakeHttp((url) =>
      url.host === "id.twitch.tv" ? reply(JSON.stringify({ status, message }), status) : undefined,
    )
    const engine = createEngine({
      store: memoryStore(),
      http,
      plugins: [twitchAPI({ clientId: "id", clientSecret: "wrong" }), rss()],
    })
    const error = await Effect.runPromise(Effect.flip(engine.open("twitch", login)))
    expect(error._tag).toBe("Unavailable")
  }
})

// Real GraphQL answers for twitchdev, trimmed to two past broadcasts, a highlight and a clip.
const gqlUser = await Bun.file(new URL("fixtures/twitch-gql-user.json", import.meta.url)).text()
const gqlVideos = await Bun.file(new URL("fixtures/twitch-gql-videos.json", import.meta.url)).text()
const devId = "141981764"
const devImage =
  "https://static-cdn.jtvnw.net/jtv_user_pictures/8a6381c7-d0c0-4576-b179-38bd5ce1d6af-profile_image-300x300.png"
// What Helix says about the same channel and videos, in its documented shape.
const devUser = {
  id: devId,
  login: "twitchdev",
  display_name: "TwitchDev",
  profile_image_url: devImage,
}
const helixVideo = (
  id: string,
  title: string,
  at: string,
  length: string,
  type: string,
  thumb: string,
) => ({
  id,
  user_id: devId,
  user_login: "twitchdev",
  user_name: "TwitchDev",
  title,
  description: "",
  created_at: at,
  published_at: at,
  url: `https://www.twitch.tv/videos/${id}`,
  thumbnail_url: `https://static-cdn.jtvnw.net/cf_vods/d2nvs31859zcd8/${thumb}//thumb/thumb${type === "highlight" ? id : 0}-%{width}x%{height}.jpg`,
  viewable: "public",
  view_count: 100,
  language: "en",
  type,
  duration: length,
})
const helixArchives = [
  helixVideo(
    "2277656159",
    "Standard Output // October 16, 2024",
    "2024-10-16T18:31:23Z",
    "53m58s",
    "archive",
    "30f3738ff535638f66df_twitchdev_44926619787_1729103477",
  ),
  helixVideo(
    "2110776323",
    "Standard Output // April 4, 2024 at 3:15pm EDT",
    "2024-04-04T19:15:46Z",
    "1h4m35s",
    "archive",
    "d90ea4923f844170d538_twitchdev_43963679115_1712258141",
  ),
]
const helixHighlights = [
  helixVideo(
    "2920470345",
    "Highlight: Standard Output // October 16, 2024",
    "2026-11-05T19:35:20Z",
    "53m58s",
    "highlight",
    "67e6260ef8cfcebd51ae_twitchdev_95987446499_5223952472",
  ),
]
const helixClip = {
  id: "LivelySaltyAyeayeNerfRedBlaster",
  url: "https://clips.twitch.tv/LivelySaltyAyeayeNerfRedBlaster",
  broadcaster_id: devId,
  broadcaster_name: "TwitchDev",
  creator_name: "batc_",
  title: "YIKES",
  created_at: "2018-10-25T19:40:03Z",
  thumbnail_url:
    "https://clips-media-assets2.twitch.tv/31035488144-offset-1672-preview-480x272.jpg",
  duration: 22.42,
  language: "en",
}

/** Helix and GraphQL for twitchdev, with Helix answering until `helix` says otherwise. */
function twitchBackends(
  plugins: "api" | "gql" | "fallback" = "fallback",
  include: readonly ("highlights" | "clips")[] = ["highlights", "clips"],
) {
  const state = {
    helix: "up" as "up" | "down" | "limited" | "refused",
    gql: undefined as ReturnType<typeof reply> | undefined,
    highlights: [] as boolean[],
  }
  const { http, requests } = fakeHttp((url, request) => {
    if (url.host === "gql.twitch.tv") {
      expect(request.method).toBe("POST")
      expect(request.headers["client-id"]).toBe("kimne78kx3ncx6brgo4mv6wki5h1ko")
      expect(request.headers.authorization).toBeUndefined()
      if (state.gql) return state.gql
      const { query, variables } = JSON.parse(request.body ?? "")
      if (query.includes("user(login: $login)"))
        return variables.login === "twitchdev"
          ? reply(gqlUser)
          : reply(JSON.stringify({ data: { user: null } }))
      expect(variables.id).toBe(devId)
      state.highlights.push(variables.highlights)
      // Twitch leaves out the lists the query's @include skips.
      const answer = JSON.parse(gqlVideos)
      if (!variables.highlights) delete answer.data.user.highlights
      if (!variables.clips) delete answer.data.user.clips
      return reply(JSON.stringify(answer))
    }
    if (url.host === "id.twitch.tv")
      return state.helix === "refused"
        ? reply(JSON.stringify({ status: 403, message: "invalid client secret" }), 403)
        : reply(JSON.stringify({ access_token: "token", expires_in: 3600 }))
    if (state.helix === "down") return reply("", 503)
    if (state.helix === "limited") return reply("", 429, { "retry-after": "60" })
    if (url.pathname === "/helix/users")
      return reply(
        JSON.stringify({ data: url.searchParams.get("login") === "twitchdev" ? [devUser] : [] }),
      )
    if (url.pathname === "/helix/videos")
      return reply(
        JSON.stringify({
          data: url.searchParams.get("type") === "highlight" ? helixHighlights : helixArchives,
        }),
      )
    if (url.pathname === "/helix/clips") return reply(JSON.stringify({ data: [helixClip] }))
    return undefined
  })
  const api = twitchAPI({ clientId: "id", clientSecret: "secret", include })
  const gql = twitchGQL({ include })
  const engine = createEngine({
    store: memoryStore(),
    http,
    plugins: [plugins === "api" ? api : plugins === "gql" ? gql : fallback([api, gql]), rss()],
  })
  const gqlRequests = () => requests.filter((entry) => entry.includes("gql.twitch.tv")).length
  return { state, engine, requests, gqlRequests }
}

test("GraphQL gives a channel and its past broadcasts without credentials", async () => {
  const { engine, requests } = twitchBackends("gql", [])
  expect(await Effect.runPromise(engine.locate("https://www.twitch.tv/TwitchDev/videos"))).toBe(
    "twitch/twitchdev",
  )
  const source = await Effect.runPromise(engine.open("twitch", "twitchdev"))
  expect(source).toMatchObject({
    key: devId,
    name: "TwitchDev",
    image: devImage,
    url: "https://www.twitch.tv/twitchdev",
  })
  expect(source.items[0]).toEqual({
    key: "twitch:2277656159",
    url: "https://www.twitch.tv/videos/2277656159",
    title: "Standard Output // October 16, 2024",
    description: "",
    author: "TwitchDev",
    publishedAt: Date.UTC(2024, 9, 16, 18, 31, 23),
    duration: 3_238_000,
    image:
      "https://static-cdn.jtvnw.net/cf_vods/d2nvs31859zcd8/30f3738ff535638f66df_twitchdev_44926619787_1729103477//thumb/thumb0-640x360.jpg",
    kind: "broadcast",
    metadata: { twitch: { videoId: "2277656159", type: "archive" } },
    language: "en",
  })
  expect(source.items.map((item) => item.kind)).toEqual(["broadcast", "broadcast"])
  expect(requests.every((entry) => entry === "POST https://gql.twitch.tv/gql")).toBe(true)
})

test("Both backends give the same videos the same items, and clips all but their thumbnail", async () => {
  const fromAPI = await Effect.runPromise(twitchBackends("api").engine.open("twitch", "twitchdev"))
  const fromGQL = await Effect.runPromise(twitchBackends("gql").engine.open("twitch", "twitchdev"))
  expect(fromGQL.items.map((item) => [item.kind, item.key])).toEqual([
    ["highlight", "twitch:2920470345"],
    ["broadcast", "twitch:2277656159"],
    ["broadcast", "twitch:2110776323"],
    ["clip", "twitch:clip:LivelySaltyAyeayeNerfRedBlaster"],
  ])
  const clipKey = "twitch:clip:LivelySaltyAyeayeNerfRedBlaster"
  const withoutClips = (items: typeof fromAPI.items) => items.filter((item) => item.key !== clipKey)
  expect(withoutClips(fromGQL.items)).toEqual(withoutClips(fromAPI.items))
  const apiClip = fromAPI.items.find((item) => item.key === clipKey)
  const gqlClip = fromGQL.items.find((item) => item.key === clipKey)
  expect(gqlClip).toEqual({
    ...apiClip!,
    image:
      "https://static-cdn.jtvnw.net/twitch-video-assets/twitch-vap-video-assets-prod-us-west-2/92569cba-24cd-4469-a35c-c1e633fe22c6/landscape/thumb/thumb-0000000000-1280x720.jpg",
  })
  expect(apiClip).toMatchObject({ duration: 22_420, language: "en", url: helixClip.url })
  const channel = ({ key, url, name, image, links }: typeof fromAPI) => ({
    key,
    url,
    name,
    image,
    links,
  })
  expect(channel(fromGQL)).toEqual(channel(fromAPI))
})

test("GraphQL asks for highlights and clips only when told to", async () => {
  const { engine, state } = twitchBackends("gql", ["clips"])
  const source = await Effect.runPromise(engine.open("twitch", "twitchdev"))
  expect(state.highlights).toEqual([false])
  expect(source.items.map((item) => item.kind)).toEqual(["broadcast", "broadcast", "clip"])
})

test("GraphQL runs only when Helix fails, and keeps the clips the feed has", async () => {
  const { engine, state, gqlRequests } = twitchBackends()
  const first = await Effect.runPromise(engine.open("twitch", "twitchdev"))
  const again = await Effect.runPromise(engine.refresh(first))
  expect(again.items).toEqual(first.items)
  expect(gqlRequests()).toBe(0)

  for (const failure of ["down", "limited", "refused"] as const) {
    state.helix = failure
    const next = await Effect.runPromise(engine.refresh(first))
    expect(next.items).toEqual(first.items)
  }
  expect(gqlRequests()).toBe(3)
})

test("A channel with only GraphQL opens through it", async () => {
  for (const failure of ["down", "limited", "refused"] as const) {
    const { engine, state } = twitchBackends()
    state.helix = failure
    const source = await Effect.runPromise(engine.open("twitch", "twitchdev"))
    expect(source).toMatchObject({ key: devId, name: "TwitchDev" })
    expect(source.items).toHaveLength(4)
  }
})

const gqlFailure = async (answer: ReturnType<typeof reply>) => {
  const { engine, state } = twitchBackends("gql")
  state.gql = answer
  const result = await Effect.runPromise(Effect.result(engine.open("twitch", "twitchdev")))
  return result._tag === "Failure" ? result.failure : undefined
}

test("GraphQL errors fail upstream, so a fallback can move on", async () => {
  // What Twitch answers, with a 200, when a query needs a client integrity token.
  const integrity = JSON.stringify({
    errors: [{ message: "failed integrity check", path: ["user"] }],
    data: { user: null },
    extensions: { challenge: { type: "integrity" } },
  })
  expect(await gqlFailure(reply(integrity))).toMatchObject({
    _tag: "UpstreamError",
    message: "Twitch's GraphQL API failed: failed integrity check",
  })
  const partial = JSON.stringify({
    errors: [{ message: "service timeout", path: ["user", "videos"] }],
    data: { user: { id: devId, archives: null } },
  })
  expect(await gqlFailure(reply(partial))).toMatchObject({ _tag: "UpstreamError" })
  const refused = JSON.stringify({
    error: "Bad Request",
    status: 400,
    message: 'The "Client-ID" header is invalid.',
  })
  expect(await gqlFailure(reply(refused, 400))).toMatchObject({
    _tag: "UpstreamError",
    message: "Twitch's GraphQL API returned 400",
  })
  expect(await gqlFailure(reply("<html></html>"))).toMatchObject({ _tag: "UpstreamError" })
  expect(await gqlFailure(reply("", 503))).toMatchObject({ _tag: "UpstreamError" })
  expect(await gqlFailure(reply("", 429, { "retry-after": "30" }))).toMatchObject({
    _tag: "RateLimited",
    retryAfter: 30_000,
  })
})

test("Channels GraphQL doesn't have are not found", async () => {
  const { engine } = twitchBackends("gql")
  const error = await Effect.runPromise(Effect.flip(engine.open("twitch", "nobody")))
  expect(error._tag).toBe("NotFound")

  const gone = twitchBackends("gql")
  const source = await Effect.runPromise(gone.engine.open("twitch", "twitchdev"))
  gone.state.gql = reply(JSON.stringify({ data: { user: null } }))
  const refreshed = await Effect.runPromise(Effect.flip(gone.engine.refresh(source)))
  expect(refreshed._tag).toBe("NotFound")
})
