import { parseArgs } from "node:util"
import { Effect } from "effect"
import { createEngine } from "./engine.ts"
import { localPlugins, spotifyCredentials, twitchCredentials } from "./local.ts"
import { defineFeed } from "./plugin-core.ts"
import { memoryStore } from "./store-core.ts"

const help = `Usage: everyrss <url> [more urls] [options]

Print the feed for a YouTube channel or playlist, a Spotify show, an Apple Podcasts show or a Twitch
channel. Give several links to merge them into one feed.

Options:
  --format <file>  rss.xml (default), feed.json, feed.md, matter.xml, calendar.ics or atom.xml
  --title <title>  The merged feed's title. Default: everyrss
  --shorts         Include YouTube Shorts
  --live           Include YouTube livestreams
  -h, --help       Show this help

Spotify needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in the environment, and Twitch needs
TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.
With YOUTUBE_API_KEY set, YouTube falls back to its API when its public feeds fail.
`

// Links copied without their scheme, like youtube.com/@mkbhd, are fine too.
const withScheme = (input: string) => (/^https?:\/\//.test(input) ? input : `https://${input}`)

export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
) {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      format: { type: "string", default: "rss.xml" },
      title: { type: "string", default: "everyrss" },
      shorts: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })
  if (values.help || positionals.length === 0)
    return { output: help, code: positionals.length === 0 && !values.help ? 1 : 0 }
  const links = positionals.map(withScheme)
  if (
    !spotifyCredentials(env) &&
    links.some((link) => URL.canParse(link) && new URL(link).hostname === "open.spotify.com")
  )
    return {
      output:
        "everyrss: Spotify needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in the environment\n",
      code: 1,
    }
  if (
    !twitchCredentials(env) &&
    links.some(
      (link) => URL.canParse(link) && /^(?:www\.|m\.)?twitch\.tv$/.test(new URL(link).hostname),
    )
  )
    return {
      output:
        "everyrss: Twitch needs TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in the environment\n",
      code: 1,
    }
  const engine = createEngine({
    store: memoryStore(),
    plugins: localPlugins(env, {
      shorts: values.shorts,
      live: values.live,
      feeds:
        links.length > 1 ? [defineFeed({ id: "merged", title: values.title, sources: links })] : [],
    }),
  })
  const program = Effect.gen(function* () {
    if (links.length > 1) {
      const merged = yield* engine.feed("merged")
      return (yield* engine.render(merged, values.format, `https://everyrss.com/${values.format}`))
        .body
    }
    const path = yield* engine.locate(links[0] ?? "")
    const source = yield* engine.openPath(path)
    const rendered = yield* engine.render(
      source,
      values.format,
      `https://everyrss.com/${path}/${values.format}`,
    )
    return rendered.body
  })
  return Effect.runPromise(
    Effect.match(program, {
      onFailure: (error) => ({ output: `everyrss: ${error.message}\n`, code: 1 }),
      onSuccess: (output) => ({ output: `${output}\n`, code: 0 }),
    }),
  )
}
