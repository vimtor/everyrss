import { DateTime, Effect, Schema, Semaphore } from "effect"
import { definePlugin, InvalidInput, Name, UpstreamError } from "@myfeed/core"
import type { FetchedItem, PluginContext } from "@myfeed/core"
import {
  matchesSpotify,
  spotifyError,
  SpotifyId,
  spotifyReference,
  spotifyShow,
} from "./spotify-shared.ts"

export { spotifyFeed } from "./spotify-feed.ts"
export { SpotifyMetadata } from "./spotify-shared.ts"

const Options = Schema.Struct({
  clientId: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^\S+$/)),
  clientSecret: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^\S+$/)),
  market: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/))),
  revision: Schema.optionalKey(Schema.String),
})
export type SpotifyOptions = typeof Options.Type

const Token = Schema.fromJsonString(
  Schema.Struct({
    access_token: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^[\x21-\x7E]+$/)),
    token_type: Schema.String.check(Schema.isPattern(/^Bearer$/i)),
    expires_in: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
  }),
)
const Show = Schema.Struct({ id: SpotifyId, name: Name })
const Images = Schema.Array(
  Schema.Struct({
    url: Schema.String.check(
      Schema.makeFilter((value) => URL.canParse(value) && new URL(value).protocol === "https:"),
    ),
    width: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    height: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
)
const Episode = Schema.Struct({
  id: SpotifyId,
  name: Schema.String,
  description: Schema.String,
  release_date: Schema.String,
  release_date_precision: Schema.Literals(["year", "month", "day"]),
  duration_ms: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  explicit: Schema.Boolean,
  languages: Schema.Array(Schema.String),
  is_playable: Schema.Boolean,
  images: Images,
})
const Page = Schema.Struct({
  items: Schema.Array(Schema.NullOr(Episode)),
  next: Schema.NullOr(Schema.String),
  offset: Schema.Int,
  limit: Schema.Int,
})

const publication = Effect.fn("spotify.publication")(function* (episode: typeof Episode.Type) {
  const value = episode.release_date
  const precision = episode.release_date_precision
  const pattern =
    precision === "year"
      ? /^\d{4}$/
      : precision === "month"
        ? /^\d{4}-\d{2}$/
        : /^\d{4}-\d{2}-\d{2}$/
  if (!pattern.test(value))
    return yield* new UpstreamError({ message: "Spotify returned an invalid release date" })
  const day =
    precision === "year" ? `${value}-01-01` : precision === "month" ? `${value}-01` : value
  const parsed = yield* Schema.decodeEffect(Schema.DateTimeUtcFromString)(`${day}T00:00:00Z`).pipe(
    Effect.mapError(
      () => new UpstreamError({ message: "Spotify returned an invalid release date" }),
    ),
  )
  if (DateTime.formatIso(parsed).slice(0, 10) !== day)
    return yield* new UpstreamError({ message: "Spotify returned an invalid release date" })
  return DateTime.toEpochMillis(parsed)
})

/** Spotify podcast catalog retrieval. Tokens stay in memory, outside content storage. */
export function spotifyAPI(options: SpotifyOptions) {
  const decoded = Schema.decodeOption(Options)(options)
  if (decoded._tag === "None")
    throw new InvalidInput({
      message: "Spotify requires nonempty client credentials and a two-letter uppercase market",
    })
  const { clientId, clientSecret, market = "US", revision = "1" } = decoded.value
  const sessions = new WeakMap<
    PluginContext["http"],
    {
      lock: Semaphore.Semaphore
      token: { value: string; expiresAt: number } | undefined
    }
  >()
  const token = Effect.fn("spotify.token")(function* (context: PluginContext, rejected?: string) {
    let session = sessions.get(context.http)
    if (!session) {
      session = { lock: Semaphore.makeUnsafe(1), token: undefined }
      sessions.set(context.http, session)
    }
    const current = session
    return yield* current.lock.withPermit(
      Effect.gen(function* () {
        const now = yield* context.now
        if (current.token && current.token.value !== rejected && current.token.expiresAt > now)
          return current.token.value
        current.token = undefined
        if (!context.http.post)
          return yield* new UpstreamError({
            message: "Spotify requires an HTTP adapter with POST support",
          })
        const response = yield* context.http.post(
          "https://accounts.spotify.com/api/token",
          "grant_type=client_credentials",
          {
            authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`,
            "content-type": "application/x-www-form-urlencoded",
          },
        )
        if (response.status !== 200) {
          if (response.status === 400)
            return yield* new UpstreamError({ message: "Spotify rejected the client credentials" })
          return yield* spotifyError(response, yield* context.now)
        }
        const result = yield* Schema.decodeEffect(Token)(response.text).pipe(
          Effect.mapError(
            () =>
              new UpstreamError({ message: "Spotify returned an invalid access token response" }),
          ),
        )
        const lifetime = result.expires_in * 1000
        current.token = {
          value: result.access_token,
          expiresAt: now + lifetime - Math.min(30_000, lifetime / 10),
        }
        return current.token.value
      }),
    )
  })
  const get = Effect.fn("spotify.get")(function* <A>(
    path: string,
    schema: Schema.Codec<A>,
    context: PluginContext,
  ) {
    const url = `https://api.spotify.com/v1/${path}${path.includes("?") ? "&" : "?"}market=${market}`
    let access = yield* token(context)
    let response = yield* context.http.get(url, { authorization: `Bearer ${access}` })
    if (response.status === 401) {
      access = yield* token(context, access)
      response = yield* context.http.get(url, { authorization: `Bearer ${access}` })
    }
    if (response.status !== 200) return yield* spotifyError(response, yield* context.now)
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(response.text).pipe(
      Effect.mapError(
        () => new UpstreamError({ message: "Spotify returned invalid catalog data" }),
      ),
    )
  })
  return definePlugin({
    id: "spotify-api",
    version: `${revision}:${market}`,
    sources: [
      {
        id: "spotify",
        revision: `${revision}:${market}`,
        backends: [
          {
            id: "spotify-api",
            revision: `${revision}:${market}`,
            matches: matchesSpotify,
            resolve: Effect.fn("spotify.resolve")(function* (url, context) {
              const reference = spotifyReference(url)
              if (!reference)
                return yield* new InvalidInput({
                  message: "Use a Spotify show or episode URL with a valid ID",
                })
              const id = reference[2]!
              const show =
                reference[1] === "show"
                  ? yield* get(`shows/${id}`, Show, context)
                  : (yield* get(
                      `episodes/${id}`,
                      Schema.Struct({ id: Schema.Literal(id), show: Show }),
                      context,
                    )).show
              if (reference[1] === "show" && show.id !== id)
                return yield* new UpstreamError({ message: "Spotify returned a different show" })
              return { upstreamKey: show.id, name: show.name, url: spotifyShow(show.id) }
            }),
            fetch: Effect.fn("spotify.fetch")(function* (source, _state, context) {
              if (!Schema.is(SpotifyId)(source.upstreamKey))
                return yield* new InvalidInput({ message: "Invalid Spotify show ID" })
              const items: FetchedItem[] = []
              // Bound retrieval to two complete pages; never publish a failed partial refresh.
              for (let offset = 0; offset < 100; offset += 50) {
                const page = yield* get(
                  `shows/${source.upstreamKey}/episodes?limit=50&offset=${offset}`,
                  Page,
                  context,
                )
                if (page.offset !== offset || page.limit !== 50 || page.items.length > 50)
                  return yield* new UpstreamError({
                    message: "Spotify returned inconsistent pagination",
                  })
                for (const episode of page.items) {
                  if (!episode || !episode.is_playable) continue
                  const publishedAt = yield* publication(episode)
                  const image = episode.images[0]
                  const item: FetchedItem = {
                    sourceId: source.id,
                    upstreamKey: `spotify:${episode.id}`,
                    url: `https://open.spotify.com/episode/${episode.id}`,
                    title: episode.name,
                    description: episode.description.slice(0, 10000),
                    author: source.name,
                    publishedAt,
                    updatedAt: publishedAt,
                    metadata: {
                      spotify: {
                        showId: source.upstreamKey,
                        episodeId: episode.id,
                        releaseDate: episode.release_date,
                        releaseDatePrecision: episode.release_date_precision,
                        durationMs: episode.duration_ms,
                        explicit: episode.explicit,
                        languages: episode.languages,
                      },
                    },
                  }
                  items.push(
                    image
                      ? {
                          ...item,
                          image: {
                            url: image.url,
                            width: image.width ?? 0,
                            height: image.height ?? 0,
                          },
                        }
                      : item,
                  )
                }
                if (page.next === null) break
              }
              return { items, freshFor: 15 * 60_000, etag: undefined, lastModified: undefined }
            }),
          },
        ],
      },
    ],
  })
}
