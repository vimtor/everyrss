import { apiKey } from "@myfeed/auth/api-key"
import { create } from "@myfeed/plugin/create"
import { fallback } from "@myfeed/plugin/fallback"
import { json } from "@myfeed/plugin/json"
import { matter } from "@myfeed/plugin/matter"
import { rss } from "@myfeed/plugin/rss"
import { sources } from "@myfeed/plugin/sources"
import { spotifyAPI, spotifyFeed } from "@myfeed/plugin/spotify"
import { youtubeAPI, youtubeFeed, youtubeRSS } from "@myfeed/plugin/youtube"
import { cloudflareD1 } from "@myfeed/storage/cloudflare-d1"
import type { MyFeedOptions } from "myfeed"

export function config(
  env: Env & {
    readonly YOUTUBE_API_KEY?: string
    readonly SPOTIFY_CLIENT_ID?: string
    readonly SPOTIFY_CLIENT_SECRET?: string
  },
): MyFeedOptions {
  return {
    storage: cloudflareD1(env.DB),
    auth: apiKey({ key: env.MYFEED_API_KEY }),
    plugins: [
      env.YOUTUBE_API_KEY
        ? fallback([youtubeRSS(), youtubeAPI({ apiKey: env.YOUTUBE_API_KEY })])
        : youtubeRSS(),
      youtubeFeed(),
      ...(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
        ? [
            spotifyAPI({
              clientId: env.SPOTIFY_CLIENT_ID,
              clientSecret: env.SPOTIFY_CLIENT_SECRET,
              market: "ES",
            }),
            spotifyFeed({
              clientId: env.SPOTIFY_CLIENT_ID,
              clientSecret: env.SPOTIFY_CLIENT_SECRET,
              market: "ES",
            }),
          ]
        : []),
      sources(),
      rss(),
      matter(),
      json(),
      create({
        id: "youtube",
        name: "YouTube",
        filter: (source) => source.provider === "youtube",
      }),
    ],
  }
}
