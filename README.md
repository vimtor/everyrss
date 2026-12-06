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
npx everyrss youtube.com/@3blue1brown
npx everyrss https://youtu.be/aircAruvnKk --format feed.json --shorts
npx everyrss youtube.com/@veritasium youtube.com/@3blue1brown --title Science   # one merged feed
```

`bunx everyrss` works too. It runs everything locally and prints the feed. Spotify needs `SPOTIFY_CLIENT_ID`
and `SPOTIFY_CLIENT_SECRET` from a [Spotify app](https://developer.spotify.com/dashboard). With
`YOUTUBE_API_KEY` set, YouTube falls back to its API when the public feeds fail.

## SDK

everyrss.com is one way to run the `everyrss` package. Use it to build your own feeds:

```sh
npm install everyrss effect
```

```ts
import { Effect } from "effect"
import { createEngine, defineFeed } from "everyrss"
import { json, rss } from "everyrss/formats"
import { filter } from "everyrss/plugin"
import { spotifyAPI } from "everyrss/spotify"
import { memoryStore } from "everyrss/store"
import { hideShorts, youtubeRSS } from "everyrss/youtube"

const engine = createEngine({
  store: memoryStore(),
  plugins: [
    youtubeRSS(),
    spotifyAPI({ clientId, clientSecret }),
    hideShorts(),
    filter((item) => !item.title.includes("#ad")),
    defineFeed({
      id: "science",
      title: "Science",
      sources: ["youtube/@veritasium", "https://www.youtube.com/@3blue1brown"],
    }),
    rss(),
    json(),
  ],
})

// One source's feed, added and fetched on first use:
const source = await Effect.runPromise(engine.open("youtube", "@3blue1brown"))
const { body } = await Effect.runPromise(engine.render(source, "rss.xml", selfUrl))

// A custom feed of several sources:
const science = await Effect.runPromise(engine.feed("science"))
await Effect.runPromise(engine.render(science, "feed.json", selfUrl))
```

Engine methods return [Effect](https://effect.website) values. Run them with `Effect.runPromise`.
`engine.refresh(source)` fetches a source again; call it on your own schedule.

| Import             | What's there                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `everyrss`         | `createEngine`, `defineFeed`, the `Item` and `Source` schemas, errors and types                |
| `everyrss/youtube` | `youtubeRSS`, `youtubeAPI`, `hideShorts`, `hideLiveStreams`                                    |
| `everyrss/spotify` | `spotifyAPI`                                                                                   |
| `everyrss/formats` | `rss`, `json`, `matter`                                                                        |
| `everyrss/store`   | `memoryStore`, `d1Store` and its `schema`                                                      |
| `everyrss/utils`   | `fallback`, `loadBalancer`                                                                     |
| `everyrss/plugin`  | `definePlugin`, `filter`, `transform`, `transformFeed` and the types to write your own plugins |

### YouTube

Two providers, so you choose how to reach YouTube. Both serve the same `/youtube/…` feeds.

|                           | `youtubeRSS()`                                                | `youtubeAPI({ apiKey })`                                                                       |
| ------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Needs                     | Nothing                                                       | A [YouTube Data API](https://console.cloud.google.com/apis/library/youtube.googleapis.com) key |
| Finding a channel         | Reads its page, which YouTube sometimes puts behind a captcha | Asks the API                                                                                   |
| Videos per list           | 15                                                            | 50                                                                                             |
| Durations and live status | No                                                            | Yes                                                                                            |
| Deleted videos            | Stay in the feed                                              | Leave the feed                                                                                 |
| Cost                      | Free                                                          | 1 quota unit to find a channel, about 3 per refresh                                            |

Both fetch a channel's long-form videos, Shorts and livestreams. Pass `lists: ["videos"]` for only
long-form videos, in fewer requests.

#### Hiding Shorts and livestreams

`hideShorts()` drops Shorts. `hideShorts({ unknown: "drop" })` also drops YouTube items it can't
classify. `hideLiveStreams()` drops upcoming and live streams and their recordings;
`hideLiveStreams({ replays: "keep" })` keeps the recordings. everyrss.com uses both, so its feeds are
long-form videos only.

### Spotify

`spotifyAPI({ clientId, clientSecret, market })` reads shows through the Spotify Web API, with an app's
client credentials. `market` is a two-letter country code for catalog availability, `US` by default.
Show and episode links both work. Unchanged shows cost nothing to refresh: Spotify answers with
`304 Not Modified` by ETag.

### Formats

`rss()`, `json()` and `matter()` each take `{ limit }` to cap their items. The first format installed
is the default. A format's `file` is the last part of its address, such as `feed.json`.

### Custom feeds

`defineFeed({ id, title, sources, steps, limit, description, link, image })` merges sources into one
feed, newest first. `sources` takes feed paths such as `youtube/@3blue1brown` or any link a
provider supports. `steps` run on this feed only, after each source's own steps. Read it with
`engine.feed(id)` and render it like any other.

### Steps

Steps run after every refresh, in order. Return `null` from `transform()` to drop an item.

```ts
filter((item) => item.duration === null || item.duration > 10 * 60_000)
transform((item) => ({ ...item, title: item.title.trim() }))
transformFeed((items) => items.slice(0, 20)) // the whole feed at once

// A version saves each item's result, so expensive checks run once per item.
// freshFor recomputes it after that many milliseconds; appliesTo limits it to some sources.
filter(async (item) => isAboutProgramming(item.title), {
  id: "programming",
  version: "1",
  freshFor: 7 * 86_400_000,
  appliesTo: (source) => source.provider === "youtube",
})
```

### Fallbacks and load balancing

`fallback()` and `loadBalancer()` combine backends for the same provider into one, and nest
inside each other:

```ts
import { fallback, loadBalancer } from "everyrss/utils"

fallback([youtubeRSS(), loadBalancer([youtubeAPI({ apiKey: keyA }), youtubeAPI({ apiKey: keyB })])])
```

`fallback()` tries backends in order. `loadBalancer()` starts each request with the next backend. Both
move on when a backend is down, rate limited or failing upstream, and stop when a channel doesn't
exist or the input is wrong. A rate-limited backend is skipped until it asked to come back. Options:
`retryCount` (0–3, retries the whole chain), `retryDelay` (ms, doubling), `timeout` per attempt (8s) and
`budget` for the whole chain (20s). everyrss.com uses `fallback([youtubeRSS(), youtubeAPI(...)])`.

### Stores

`memoryStore()` keeps everything in memory. `d1Store(db)` keeps sources and saved step results in
SQLite through D1's interface: pass Cloudflare D1 directly, or wrap `bun:sqlite` or libSQL in
`prepare`, `bind`, `all`, `run` and `batch`. Create its tables with the exported `schema`.
`d1Store(db, { columns, available })` saves extra columns of your own and hides rows, which is how
everyrss.com keeps refresh schedules and takedowns in the same table.

### Writing plugins

A plugin is an object with any of `providers`, `steps`, `feedSteps`, `formats` and `feeds`:

```ts
import { definePlugin } from "everyrss/plugin"

definePlugin({
  id: "articles",
  providers: [
    {
      id: "articles", // the first part of its feed addresses: /articles/{ref}
      matches: (url) => url.hostname === "example.com",
      ref: (url) => url.pathname.slice(1) || undefined,
      url: (ref) => new URL(`https://example.com/${ref}`),
      resolve: (url, { http }) => …, // Effect of { key, url, name, image }
      fetch: (source, { http }) => …, // Effect of { items, removed?, notModified?, validators? }
    },
  ],
})
```

`fetch` gets the items the last refresh kept and its validators, such as ETags, for conditional
requests. Return `notModified: true` when upstream says nothing changed, and `removed` for items
upstream confirmed are gone.

## Self-hosting

everyrss.com is `packages/worker`, a Cloudflare Worker with D1, built on the SDK above. To run your own copy of it:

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
bunx wrangler secret put YOUTUBE_API_KEY   # optional, for the YouTube API fallback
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

Releases: bump the version in `packages/core/package.json` and push to `main`. GitHub Actions publishes it
to npm with trusted publishing.

## License

MIT
