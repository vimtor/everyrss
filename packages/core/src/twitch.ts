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

/** Twitch video durations such as "6h26m14s", in seconds. */
const seconds = (value: string) => {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value)
  if (!match) return 0
  const [hours, minutes, secs] = match.slice(1).map((part) => Number(part ?? 0))
  return ((hours ?? 0) * 60 + (minutes ?? 0)) * 60 + (secs ?? 0)
}

/**
 * Twitch says "other" for a language it doesn't list. Helix writes codes like "en", and GraphQL
 * also like "EN" or "ZH_HK".
 */
const language = (value: string | null | undefined) => {
  const code = value?.toLowerCase().replaceAll("_", "-")
  return code === undefined || code === "" || code === "other" ? {} : { language: code }
}

/** Helix sizes thumbnails with %{width}x%{height}, and GraphQL with {width}x{height}. */
const thumbnail = (url: string) =>
  url.replace(/%?\{width\}/g, "640").replace(/%?\{height\}/g, "360")

/** What every Twitch backend shares, so they can stand in for each other in `fallback()`. */
const twitchLinks = {
  id: "twitch",
  name: "Twitch",
  matches: (url: URL) =>
    (url.protocol === "https:" || url.protocol === "http:") &&
    hosts.includes(url.hostname) &&
    reference(url) !== undefined,
  ref: (url: URL) => reference(url),
  url: (ref: string) =>
    loginPattern.test(ref) ? new URL(`https://www.twitch.tv/${ref.toLowerCase()}`) : undefined,
} as const

interface Channel {
  readonly id: string
  readonly login: string
  readonly name: string
  readonly image: string
}

const channelSource = (channel: Channel) => ({
  key: channel.id,
  url: `https://www.twitch.tv/${channel.login}`,
  name: channel.name,
  image: channel.image || null,
  links: [],
})

interface Video {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly channel: string
  readonly publishedAt: DateTime.Utc
  readonly seconds: number
  readonly thumbnail: string
  /** Helix's word for it: "archive", "highlight" or "upload". */
  readonly type: string
  readonly language: string | null | undefined
}

interface Clip {
  readonly slug: string
  readonly title: string
  readonly creator: string
  readonly channel: string
  readonly createdAt: DateTime.Utc
  readonly seconds: number
  readonly thumbnail: string
  readonly language: string | null | undefined
}

/** Items alike from every backend, so the same video keeps one key. */
const videoItem = (video: Video): Item => ({
  key: `twitch:${video.id}`,
  url: `https://www.twitch.tv/videos/${video.id}`,
  title: video.title,
  description: video.description,
  author: video.channel,
  publishedAt: DateTime.toEpochMillis(video.publishedAt),
  duration: video.seconds > 0 ? video.seconds * 1000 : null,
  image: thumbnail(video.thumbnail),
  kind: video.type === "highlight" ? "highlight" : "broadcast",
  metadata: { twitch: { videoId: video.id, type: video.type } },
  ...language(video.language),
})

const clipItem = (clip: Clip): Item => ({
  key: `twitch:clip:${clip.slug}`,
  url: `https://clips.twitch.tv/${clip.slug}`,
  title: clip.title,
  description: `Clip by ${clip.creator}`,
  author: clip.channel,
  publishedAt: DateTime.toEpochMillis(clip.createdAt),
  duration: clip.seconds > 0 ? Math.round(clip.seconds * 1000) : null,
  image: thumbnail(clip.thumbnail),
  kind: "clip",
  metadata: { twitch: { clipId: clip.slug } },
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
    ...twitchLinks,
    resolve: Effect.fn("twitch.resolve")(function* (url, context) {
      const login = reference(url)
      if (login === undefined) return yield* new NotFound({ message: "Not a Twitch channel link" })
      const result = yield* get(`users?login=${encodeURIComponent(login)}`, Users, context)
      const user = result.data[0]
      if (!user) return yield* new NotFound({ message: "Channel not found on Twitch" })
      return channelSource({
        id: user.id,
        login: user.login,
        name: user.display_name,
        image: user.profile_image_url,
      })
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
      const videos = pages.flatMap((page) =>
        page.data.map((video) =>
          videoItem({
            id: video.id,
            title: video.title,
            description: video.description,
            channel: video.user_name,
            publishedAt: video.published_at ?? video.created_at,
            seconds: seconds(video.duration),
            thumbnail: video.thumbnail_url,
            type: video.type,
            language: video.language,
          }),
        ),
      )
      const items = [
        ...videos,
        ...clips.map((clip) =>
          clipItem({
            slug: clip.id,
            title: clip.title,
            creator: clip.creator_name,
            channel: clip.broadcaster_name,
            createdAt: clip.created_at,
            seconds: clip.duration,
            thumbnail: clip.thumbnail_url,
            language: clip.language,
          }),
        ),
      ]
      return { items }
    }),
  }
  return definePlugin({ id: "twitch-api", providers: [provider] })
}
