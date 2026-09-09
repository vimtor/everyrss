import { Effect, Schema } from "effect"
import { definePlugin } from "@feedbrew/core"
import { spotifyClient } from "./spotify-client.ts"
import type { SpotifyOptions } from "./spotify-client.ts"
import { SpotifyImages, SpotifyMetadata, spotifyReference } from "./spotify-shared.ts"

/** Profile artwork from the show catalog, not the episode selected by Spotify's embed player. */
export function spotifyFeed(options: SpotifyOptions) {
  const client = spotifyClient(options)
  return definePlugin({
    id: "spotify-feed",
    version: `2:${client.revision}`,
    feedTransforms: [
      {
        id: "show-branding",
        revision: "2",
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
          const show = yield* client.get(
            `shows/${showId}`,
            Schema.Struct({ id: Schema.Literal(showId), images: SpotifyImages }),
            context,
          )
          const image = show.images[0]
          return image ? { ...document, image: { url: image.url } } : document
        }),
      },
    ],
  })
}
