# everyrss

Feeds for YouTube channels and Spotify shows. <https://everyrss.com>

```
https://everyrss.com/youtube/@3blue1brown
https://everyrss.com/spotify/2IqXAVFR4e0Bmyjsdc8QzF
```

Free, with no accounts. Paste the address into any feed reader, podcast app or read-later app.

## Feeds

| Address                            | What it is                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/youtube/{@handle or channel ID}` | A channel's long-form videos, without Shorts or livestreams                                              |
| `/spotify/{show ID}`               | A show's latest episodes, linking to Spotify                                                             |
| `/{link}` or `/?url={link}`        | Redirects any YouTube or Spotify link to its feed: videos, `youtu.be`, episodes, `/c/` and `/user/` URLs |

Putting `everyrss.com/` in front of a link works too: `everyrss.com/https://www.youtube.com/@3blue1brown`.

Add a file name for another format:

| File                | Format                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `rss.xml` (default) | RSS 2.0                                                                                            |
| `feed.json`         | [JSON Feed 1.1](https://jsonfeed.org), with each item's kind and duration under `_everyrss`        |
| `matter.xml`        | RSS for [Matter](https://getmatter.com), which only picks up new items when the build date changes |

```
https://everyrss.com/youtube/@3blue1brown/feed.json
https://everyrss.com/youtube/@3blue1brown/matter.xml
```

Feeds list the latest 50 items, newest first, and link to the original video or episode. everyrss
doesn't host any media.

## Limits

- Feeds refresh about once an hour and may be cached for 15 minutes.
- Adding a channel or show nobody has used yet is limited per IP address. Reading feeds that exist isn't.
- Feeds nobody reads for 30 days are removed, and come back the next time someone opens them.
- Errors: `404` unknown channel or show, `429` too many new feeds (see `Retry-After`), `503` new feeds paused
  or at capacity. Feeds that already exist keep working.

To report abuse or ask for a feed to be taken down, open an issue.

## CLI

```sh
bunx everyrss https://www.youtube.com/@3blue1brown
bunx everyrss https://youtu.be/aircAruvnKk --format feed.json --shorts
```

`npx everyrss` works too. It runs everything locally and prints the feed. Spotify needs `SPOTIFY_CLIENT_ID` and
`SPOTIFY_CLIENT_SECRET` from a [Spotify app](https://developer.spotify.com/dashboard).

## Engine

`@everyrss/core` is the engine behind everyrss.com (`npm install @everyrss/core effect`). Plugins add
sources, steps that filter or change items, and formats:

```ts
import { Effect } from "effect"
import { createEngine, filter, memoryStore } from "@everyrss/core"
import { json, matter, rss } from "@everyrss/core/formats"
import { spotify } from "@everyrss/core/spotify"
import { hideLiveStreams, hideShorts, youtube } from "@everyrss/core/youtube"

const engine = createEngine({
  store: memoryStore(),
  plugins: [
    youtube(),
    spotify({ clientId, clientSecret }),
    hideShorts(),
    hideLiveStreams(),
    filter((item) => !item.title.includes("#ad")),
    // A `version` saves each item's result, so expensive checks run once per item.
    filter(async (item) => isAboutProgramming(item.title), { id: "programming", version: "1" }),
    rss(),
    json(),
    matter(),
  ],
})

const source = await Effect.runPromise(engine.open("youtube", "@3blue1brown"))
const { body } = await Effect.runPromise(engine.render(source, "rss.xml", selfUrl))
```

- **Providers** turn links into sources and fetch their items. `youtube()` reads YouTube's public
  feeds, without an API key. `youtube({ apiKey })` adds a YouTube Data API key, used only to look up
  an `@handle` when YouTube answers its channel page with a captcha. `youtube({ lists: ["videos"] })` fetches only long-form videos, in one
  request. `spotify()` uses the Spotify Web API.
- **Steps** run after every refresh, in order. Return `null` from `transform()` to drop an item.
- **Formats** render a feed. A format's `file` is the last part of its address.
- **Stores** keep sources and saved step results. `memoryStore()` ships with the engine; the Worker
  uses D1.

Write your own with `definePlugin({ id, providers, steps, formats })`.

## Self-hosting

everyrss.com is `packages/worker`, a Cloudflare Worker with D1. To run your own:

```sh
bun install
cp packages/worker/.dev.vars.example packages/worker/.dev.vars   # optional Spotify credentials
bun run dev                                                       # http://localhost:8787
```

To deploy, create a D1 database, put its ID in `packages/worker/wrangler.jsonc`, then:

```sh
cd packages/worker
bunx wrangler d1 migrations apply everyrss --remote
bunx wrangler secret put SPOTIFY_CLIENT_ID
bunx wrangler secret put SPOTIFY_CLIENT_SECRET
bunx wrangler deploy
```

Limits are variables in `wrangler.jsonc`: `MAX_SOURCES`, `NEW_SOURCES_ENABLED`, `REFRESH_BATCH`, and
the `NEW_SOURCES` and `READS` rate limits. Take a feed down with:

```sh
bunx wrangler d1 execute everyrss --remote --command "UPDATE sources SET blocked = 1 WHERE id = 'youtube:UC…'"
```

## Development

```sh
bun run check    # Oxlint, TypeScript and Effect diagnostics
bun run format
bun run test
bun run cli https://www.youtube.com/@3blue1brown
```

## License

MIT
