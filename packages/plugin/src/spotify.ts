import { DateTime, Effect, Schema } from "effect"
import { definePlugin, InvalidInput, ItemDuration, Name, UpstreamError } from "@feedbrew/core"
import type { FetchedItem } from "@feedbrew/core"
import { spotifyClient } from "./spotify-client.ts"
import type { SpotifyOptions } from "./spotify-client.ts"
import {
  matchesSpotify,
  SpotifyId,
  SpotifyImages,
  spotifyReference,
  spotifyShow,
} from "./spotify-shared.ts"

export { SpotifyMetadata } from "./spotify-shared.ts"
export type { SpotifyOptions } from "./spotify-client.ts"
const Show = Schema.Struct({ id: SpotifyId, name: Name })
const Episode = Schema.Struct({
  id: SpotifyId,
  name: Schema.String,
  description: Schema.String,
  release_date: Schema.String,
  release_date_precision: Schema.Literals(["year", "month", "day"]),
  duration_ms: ItemDuration,
  explicit: Schema.Boolean,
  languages: Schema.Array(Schema.String),
  is_playable: Schema.Boolean,
  images: SpotifyImages,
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

/** Spotify podcast content and show artwork. Tokens stay outside content storage. */
export function spotifyAPI(options: SpotifyOptions) {
  const { get, revision } = spotifyClient(options)
  return definePlugin({
    id: "spotify-api",
    version: `3:${revision}`,
    sources: [
      {
        id: "spotify",
        revision,
        backends: [
          {
            id: "spotify-api",
            revision,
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
              const show = yield* get(
                `shows/${source.upstreamKey}`,
                Schema.Struct({ id: Schema.Literal(source.upstreamKey), images: SpotifyImages }),
                context,
              )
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
                    duration: episode.duration_ms,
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
              const image = show.images[0]
              return {
                items,
                image: image ? { url: image.url } : null,
                freshFor: 15 * 60_000,
                etag: undefined,
                lastModified: undefined,
              }
            }),
          },
        ],
      },
    ],
  })
}
