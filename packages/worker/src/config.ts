import { apiKey } from "@feedbrew/auth/api-key"
import { create } from "@feedbrew/plugin/create"
import { fallback } from "@feedbrew/plugin/fallback"
import { json } from "@feedbrew/plugin/json"
import { matter } from "@feedbrew/plugin/matter"
import { rss } from "@feedbrew/plugin/rss"
import { sources } from "@feedbrew/plugin/sources"
import { spotifyAPI, spotifyFeed } from "@feedbrew/plugin/spotify"
import { youtubeAPI, youtubeFeed, youtubeRSS } from "@feedbrew/plugin/youtube"
import { cloudflareD1 } from "@feedbrew/storage/cloudflare-d1"
import type { FeedBrewOptions } from "feedbrew"

export function config(
  env: Env & {
    readonly YOUTUBE_API_KEY?: string
    readonly SPOTIFY_CLIENT_ID?: string
    readonly SPOTIFY_CLIENT_SECRET?: string
  },
): FeedBrewOptions {
  return {
    storage: cloudflareD1(env.DB),
    auth: apiKey({ key: env.FEEDBREW_API_KEY }),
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
