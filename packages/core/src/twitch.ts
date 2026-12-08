import { DateTime, Effect, Schema } from "effect"
import {
  InvalidInput,
  NotFound,
  RateLimited,
  retryAfter,
  Unavailable,
  UpstreamError,
} from "./errors.ts"
import type { HttpReply } from "./http.ts"
import { definePlugin } from "./plugin-core.ts"
import type { PluginContext, Provider } from "./plugin-core.ts"
import type { Item } from "./schema.ts"

const loginPattern = /^[a-zA-Z0-9_]{1,25}$/
const hosts = ["twitch.tv", "www.twitch.tv", "m.twitch.tv"]
// Twitch's own pages on the same host, which aren't channels.
const reserved = new Set([
  "about",
  "activate",
  "ads",
  "blog",
  "brand",
  "creatorcamp",
  "directory",
  "downloads",
  "drops",
  "friends",
  "inventory",
  "jobs",
  "legal",
  "login",
  "logout",
  "oauth",
  "p",
  "password",
  "privacy",
  "register",
  "search",
  "security",
  "settings",
  "signup",
  "store",
  "subscriptions",
  "terms",
  "turbo",
  "videos",
  "wallet",
])

const Users = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      login: Schema.String,
      display_name: Schema.String,
      profile_image_url: Schema.String,
    }),
  ),
})
const Videos = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      user_name: Schema.String,
      title: Schema.String,
      description: Schema.String,
      created_at: Schema.DateTimeUtcFromString,
      // Twitch leaves it empty for videos it hasn't published, such as some past broadcasts.
      published_at: Schema.NullOr(Schema.DateTimeUtcFromString),
      url: Schema.String,
      thumbnail_url: Schema.String,
      type: Schema.String,
      duration: Schema.String,
      language: Schema.optionalKey(Schema.String),
    }),
  ),
})
const Clips = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      url: Schema.String,
      broadcaster_name: Schema.String,
      creator_name: Schema.String,
      title: Schema.String,
      created_at: Schema.DateTimeUtcFromString,
      thumbnail_url: Schema.String,
      duration: Schema.Finite,
      language: Schema.optionalKey(Schema.String),
    }),
  ),
})
const Token = Schema.fromJsonString(
  Schema.Struct({ access_token: Schema.String, expires_in: Schema.Finite }),
)

type TwitchVideo = (typeof Videos.Type.data)[number]
type TwitchClip = (typeof Clips.Type.data)[number]

/** What to fetch besides a channel's past broadcasts. */
export type TwitchExtra = "highlights" | "clips"

export interface TwitchOptions {
  readonly clientId: string
  readonly clientSecret: string
  /** Also fetch highlights or clips. Default: neither. */
  readonly include?: readonly TwitchExtra[]
}

const reference = (url: URL) => {
  const login = /^\/([a-zA-Z0-9_]{1,25})(?:\/videos)?\/?$/.exec(url.pathname)?.[1]
  if (login === undefined) return undefined
  const ref = login.toLowerCase()
  return reserved.has(ref) ? undefined : ref
}

function failure(response: HttpReply, now: number) {
  if (response.status === 429)
    return new RateLimited({
      message: "Twitch is limiting requests",
      retryAfter: retryAfter(response.headers["retry-after"], now),
    })
  if (response.status === 401 || response.status === 403)
    return new Unavailable({ message: "Twitch rejected the API credentials" })
  if (response.status === 400 || response.status === 404)
    return new NotFound({ message: "Channel not found on Twitch" })
  return new UpstreamError({ message: `Twitch returned ${response.status}` })
}

function tokenFailure(response: HttpReply, now: number) {
  if (response.status === 429)
    return new RateLimited({
      message: "Twitch is limiting token requests",
      retryAfter: retryAfter(response.headers["retry-after"], now),
    })
  if (response.status >= 500)
    return new UpstreamError({ message: `Twitch returned ${response.status}` })
  return new Unavailable({ message: "Twitch rejected the API credentials" })
}

/** Twitch video durations such as "6h26m14s", in milliseconds. */
const duration = (value: string) => {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value)
  if (!match) return null
  const [hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  const total = ((hours ?? 0) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0)
  return total > 0 ? total * 1000 : null
}

/** Twitch says "other" for a language it doesn't list. */
const language = (value: string | undefined) =>
  value === undefined || value === "" || value === "other" ? {} : { language: value }

const thumbnail = (url: string) => url.replaceAll("%{width}", "640").replaceAll("%{height}", "360")

const fromVideo = (video: TwitchVideo): Item => ({
  key: `twitch:${video.id}`,
  url: video.url,
  title: video.title,
  description: video.description,
  author: video.user_name,
  publishedAt: DateTime.toEpochMillis(video.published_at ?? video.created_at),
  duration: duration(video.duration),
  image: thumbnail(video.thumbnail_url),
  kind: video.type === "highlight" ? "highlight" : "broadcast",
  metadata: { twitch: { videoId: video.id, type: video.type } },
  ...language(video.language),
})

const fromClip = (clip: TwitchClip): Item => ({
  key: `twitch:clip:${clip.id}`,
  url: clip.url,
  title: clip.title,
  description: `Clip by ${clip.creator_name}`,
  author: clip.broadcaster_name,
  publishedAt: DateTime.toEpochMillis(clip.created_at),
  duration: clip.duration > 0 ? clip.duration * 1000 : null,
  image: thumbnail(clip.thumbnail_url),
  kind: "clip",
  metadata: { twitch: { clipId: clip.id } },
  ...language(clip.language),
})

/** Twitch channels through the Helix API, with an app access token from client credentials. */
export function twitchAPI(options: TwitchOptions) {
  if (!options.clientId || !options.clientSecret)
    throw new InvalidInput({ message: "Twitch needs a client ID and secret" })
  let token: { value: string; expiresAt: number } | undefined

  const accessToken = Effect.fn("twitch.token")(function* (context: PluginContext) {
    const now = yield* context.now
    if (token && token.expiresAt > now) return token.value
    const response = yield* context.http.post(
      "https://id.twitch.tv/oauth2/token",
      new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        grant_type: "client_credentials",
      }).toString(),
      { "content-type": "application/x-www-form-urlencoded" },
    )
    if (response.status !== 200) return yield* tokenFailure(response, now)
    const result = yield* Schema.decodeEffect(Token)(response.text).pipe(
      Effect.mapError(() => new UpstreamError({ message: "Twitch returned an invalid token" })),
    )
    token = { value: result.access_token, expiresAt: now + result.expires_in * 1000 - 60_000 }
    return token.value
  })

  const request = (path: string, context: PluginContext) =>
    Effect.gen(function* () {
      const url = `https://api.twitch.tv/helix/${path}`
      const send = Effect.gen(function* () {
        const authorization = `Bearer ${yield* accessToken(context)}`
        return yield* context.http.get(url, {
          "client-id": options.clientId,
          authorization,
        })
      })
      let response = yield* send
      if (response.status === 401) {
        token = undefined
        response = yield* send
      }
      if (response.status !== 200) return yield* failure(response, yield* context.now)
      return response
    })

  const decode = <A>(schema: Schema.Decoder<A>, text: string) =>
    Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new UpstreamError({ message: "Twitch returned unexpected data" })),
    )

  const get = <A>(path: string, schema: Schema.Decoder<A>, context: PluginContext) =>
    request(path, context).pipe(Effect.flatMap((response) => decode(schema, response.text)))

  const provider: Provider = {
    id: "twitch",
    name: "Twitch",
    matches: (url) =>
      (url.protocol === "https:" || url.protocol === "http:") &&
      hosts.includes(url.hostname) &&
      reference(url) !== undefined,
    ref: (url) => reference(url),
    url: (ref) =>
      loginPattern.test(ref) ? new URL(`https://www.twitch.tv/${ref.toLowerCase()}`) : undefined,
    resolve: Effect.fn("twitch.resolve")(function* (url, context) {
      const login = reference(url)
      if (login === undefined) return yield* new NotFound({ message: "Not a Twitch channel link" })
      const result = yield* get(`users?login=${encodeURIComponent(login)}`, Users, context)
      const user = result.data[0]
      if (!user) return yield* new NotFound({ message: "Channel not found on Twitch" })
      return {
        key: user.id,
        url: `https://www.twitch.tv/${user.login}`,
        name: user.display_name,
        image: user.profile_image_url || null,
        links: [],
      }
    }),
    fetch: Effect.fn("twitch.fetch")(function* (source, context) {
      // One token for the requests below, which run at the same time.
      yield* accessToken(context)
      const include = new Set(options.include ?? [])
      const types = include.has("highlights") ? ["archive", "highlight"] : ["archive"]
      const pages = yield* Effect.forEach(
        types,
        (type) =>
          get(
            `videos?user_id=${encodeURIComponent(source.key)}&first=50&type=${type}`,
            Videos,
            context,
          ),
        { concurrency: "unbounded" },
      )
      const clips = include.has("clips")
        ? (yield* get(
            `clips?broadcaster_id=${encodeURIComponent(source.key)}&first=50`,
            Clips,
            context,
          )).data
        : []
      const items = [...pages.flatMap((page) => page.data.map(fromVideo)), ...clips.map(fromClip)]
      return { items }
    }),
  }
  return definePlugin({ id: "twitch-api", providers: [provider] })
}
