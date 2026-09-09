import { Effect, Schema } from "effect"
import { definePlugin, UpstreamError } from "@myfeed/core"
import { spotifyError, SpotifyMetadata, spotifyReference, spotifyShow } from "./spotify-shared.ts"

const Embed = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    thumbnail_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
)

/** Show artwork via Spotify's public oEmbed endpoint, independent of retrieval credentials. */
export function spotifyFeed() {
  return definePlugin({
    id: "spotify-feed",
    version: "1",
    feedTransforms: [
      {
        id: "show-branding",
        revision: "1",
        freshFor: 3_600_000,
        apply: Effect.fn("spotifyFeed.brand")(function* (document, context) {
          const reference = URL.canParse(document.link)
            ? spotifyReference(new URL(document.link))
            : null
          let showId = reference?.[1] === "show" ? reference[2] : undefined
          if (!showId) {
            const items = [...document.items].sort(
              (a, b) => b.publishedAt - a.publishedAt || a.upstreamKey.localeCompare(b.upstreamKey),
            )
            const metadata = Schema.decodeUnknownOption(Schema.Array(SpotifyMetadata))(
              items.map((item) => item.metadata.spotify),
            )
            if (metadata._tag === "None" || metadata.value.length === 0) return document
            showId = metadata.value[0]!.showId
          }
          const response = yield* context.http.get(
            `https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyShow(showId))}`,
          )
          if (response.status !== 200) return yield* spotifyError(response, yield* context.now)
          const embed = yield* Schema.decodeEffect(Embed)(response.text).pipe(
            Effect.mapError(
              () => new UpstreamError({ message: "Spotify returned invalid show artwork data" }),
            ),
          )
          if (!embed.thumbnail_url) return document
          if (
            !URL.canParse(embed.thumbnail_url) ||
            new URL(embed.thumbnail_url).protocol !== "https:"
          )
            return yield* new UpstreamError({
              message: "Spotify returned an invalid show artwork URL",
            })
          return { ...document, image: { url: embed.thumbnail_url } }
        }),
      },
    ],
  })
}
