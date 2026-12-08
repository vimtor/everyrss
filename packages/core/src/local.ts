import { applePodcasts } from "./apple.ts"
import { atom, ical, json, markdown, matter, rss } from "./formats.ts"
import type { Plugin } from "./plugin-core.ts"
import { spotifyAPI } from "./spotify.ts"
import { twitchAPI } from "./twitch.ts"
import { fallback } from "./utils.ts"
import { hideLiveStreams, hideShorts, youtubeAPI, youtubeRSS } from "./youtube.ts"

type Env = Readonly<Record<string, string | undefined>>

export const spotifyCredentials = (env: Env) =>
  env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
    ? { clientId: env.SPOTIFY_CLIENT_ID, clientSecret: env.SPOTIFY_CLIENT_SECRET }
    : undefined

export const twitchCredentials = (env: Env) =>
  env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET
    ? { clientId: env.TWITCH_CLIENT_ID, clientSecret: env.TWITCH_CLIENT_SECRET }
    : undefined

/**
 * The built-in plugins of a local run, shared by the CLI and the MCP server: every provider whose
 * credentials are in the environment, YouTube's filters and every format.
 */
export function localPlugins(
  env: Env,
  options: { shorts?: boolean; live?: boolean; feeds?: readonly Plugin[] } = {},
): readonly Plugin[] {
  const spotify = spotifyCredentials(env)
  const twitch = twitchCredentials(env)
  return [
    env.YOUTUBE_API_KEY
      ? fallback([youtubeRSS(), youtubeAPI({ apiKey: env.YOUTUBE_API_KEY })])
      : youtubeRSS(),
    ...(spotify ? [spotifyAPI(spotify)] : []),
    ...(twitch ? [twitchAPI(twitch)] : []),
    applePodcasts(),
    ...(options.shorts === true ? [] : [hideShorts()]),
    ...(options.live === true ? [] : [hideLiveStreams()]),
    ...(options.feeds ?? []),
    rss(),
    json(),
    markdown(),
    matter(),
    ical(),
    atom(),
  ]
}
