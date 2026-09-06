import { httpBasic } from "@myfeed/auth/http-basic"
import { aggregator } from "@myfeed/plugin/aggregator"
import { rss } from "@myfeed/plugin/rss"
import { sourceFeeds } from "@myfeed/plugin/source-feeds"
import { hideShorts, youtubeAPI, youtubeRSS } from "@myfeed/plugin/youtube"
import { cloudflareD1 } from "@myfeed/storage/cloudflare-d1"
import type { MyFeedOptions } from "myfeed"
import { fallback } from "myfeed"

export function config(env: Env & { readonly YOUTUBE_API_KEY?: string }): MyFeedOptions {
  return {
    storage: cloudflareD1(env.DB),
    auth: httpBasic({ username: "admin", password: env.MYFEED_PASSWORD }),
    plugins: [
      env.YOUTUBE_API_KEY
        ? fallback([youtubeRSS(), youtubeAPI({ apiKey: env.YOUTUBE_API_KEY })])
        : youtubeRSS(),
      hideShorts(),
      sourceFeeds(),
      rss(),
      aggregator({
        id: "youtube",
        name: "YouTube",
        filter: (source) => source.provider === "youtube",
      }),
    ],
  }
}
