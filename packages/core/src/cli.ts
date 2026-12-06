import { parseArgs } from "node:util"
import { Effect } from "effect"
import { createEngine, memoryStore } from "./index.ts"
import { json, matter, rss } from "./formats.ts"
import { spotify } from "./spotify.ts"
import { hideLiveStreams, hideShorts, youtube } from "./youtube.ts"

const help = `Usage: everyrss <url> [options]

Print the feed for a YouTube channel or Spotify show.

Options:
  --format <file>  rss.xml (default), feed.json or matter.xml
  --shorts         Include YouTube Shorts
  --live           Include YouTube livestreams
  -h, --help       Show this help

Spotify needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in the environment.
`

export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
) {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      format: { type: "string", default: "rss.xml" },
      shorts: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })
  const [input] = positionals
  if (values.help || input === undefined)
    return { output: help, code: input === undefined && !values.help ? 1 : 0 }
  // Links copied without their scheme, like youtube.com/@mkbhd, are fine too.
  const link = /^https?:\/\//.test(input) ? input : `https://${input}`
  const spotifyCredentials = env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
  if (!spotifyCredentials && URL.canParse(link) && new URL(link).hostname === "open.spotify.com")
    return {
      output:
        "everyrss: Spotify needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in the environment\n",
      code: 1,
    }
  const engine = createEngine({
    store: memoryStore(),
    plugins: [
      youtube(),
      ...(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
        ? [spotify({ clientId: env.SPOTIFY_CLIENT_ID, clientSecret: env.SPOTIFY_CLIENT_SECRET })]
        : []),
      ...(values.shorts ? [] : [hideShorts()]),
      ...(values.live ? [] : [hideLiveStreams()]),
      rss(),
      json(),
      matter(),
    ],
  })
  const program = Effect.gen(function* () {
    const path = yield* engine.locate(link)
    const [provider = "", ...ref] = path.split("/")
    const source = yield* engine.open(provider, ref.join("/"))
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
