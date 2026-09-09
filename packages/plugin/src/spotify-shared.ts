import { DateTime, Schema } from "effect"
import { NotFound, RateLimited, UpstreamError } from "@feedbrew/core"
import type { HttpReply } from "@feedbrew/core"

export const SpotifyId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9]{22}$/))
export const SpotifyImages = Schema.Array(
  Schema.Struct({
    url: Schema.String.check(
      Schema.makeFilter((value) => URL.canParse(value) && new URL(value).protocol === "https:"),
    ),
    width: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    height: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
)
export const SpotifyMetadata = Schema.Struct({
  showId: SpotifyId,
  episodeId: SpotifyId,
  releaseDate: Schema.String,
  releaseDatePrecision: Schema.Literals(["year", "month", "day"]),
  durationMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  explicit: Schema.Boolean,
  languages: Schema.Array(Schema.String),
})
export type SpotifyMetadata = typeof SpotifyMetadata.Type

export const matchesSpotify = (url: URL) =>
  url.protocol === "https:" &&
  url.hostname === "open.spotify.com" &&
  url.port === "" &&
  url.username === "" &&
  url.password === "" &&
  /^\/(?:intl-[a-zA-Z-]+\/)?(?:show|episode)\//.test(url.pathname)

export const spotifyReference = (url: URL) =>
  matchesSpotify(url)
    ? url.pathname.match(/^\/(?:intl-[a-zA-Z-]+\/)?(show|episode)\/([a-zA-Z0-9]{22})\/?$/)
    : null

export const spotifyShow = (id: string) => `https://open.spotify.com/show/${id}`

export function spotifyError(response: HttpReply, now: number) {
  if (response.status === 429) {
    const retry = response.headers["retry-after"] ?? "60"
    const date = DateTime.make(retry)
    const delay = /^\d+$/.test(retry)
      ? Number(retry) * 1000
      : date._tag === "Some"
        ? Math.max(0, DateTime.toEpochMillis(date.value) - now)
        : 60_000
    return new RateLimited({
      message: "Spotify quota or rate limit exceeded",
      retryAfter: Number.isFinite(delay) ? delay : 60_000,
    })
  }
  if (response.status === 404) return new NotFound({ message: "Spotify show or episode not found" })
  return new UpstreamError({
    message:
      response.status === 401 || response.status === 403
        ? "Spotify denied API access; check app credentials, Premium status, and app restrictions"
        : `Spotify returned ${response.status}`,
  })
}
