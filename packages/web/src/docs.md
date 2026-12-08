# everyrss docs

build rss and json feeds from youtube channels, spotify shows and anything else you write a plugin
for. [everyrss.com](https://everyrss.com) is a free public instance built with this package, and
[its code](https://github.com/vimtor/everyrss/tree/main/packages/web) is one example of what you can
make.

## install

```sh
npm install everyrss
```

it ships as esm for node, bun, deno and cloudflare workers.

## quick start

```ts
import { Engine, Feed, Format, Spotify, Step, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss(),
    Spotify.api({ clientId, clientSecret }),
    YouTube.hideShorts(),
    Step.filter((item) => !item.title.includes("#ad")),
    Feed.define({
      id: "science",
      title: "Science",
      sources: ["youtube/@veritasium", "https://www.youtube.com/@3blue1brown"],
    }),
    Format.rss(),
    Format.json(),
  ],
})

// One source's feed, added and fetched on first use:
const source = await engine.open("youtube", "@3blue1brown")
const { body } = await engine.render(source, "rss.xml", selfUrl)

// Your own feed of several sources:
const science = await engine.feed("science")
await engine.render(science, "feed.json", selfUrl)
```

everything comes from `everyrss` as a namespace per concept. methods return promises, and failures
reject with [everyrss errors](#errors) you can check with `instanceof`.

| Namespace  | What's there                                                           |
| ---------- | ---------------------------------------------------------------------- |
| `Engine`   | `create`                                                               |
| `Server`   | `handler`, a fetch handler for bun, workers, node or hono              |
| `Feed`     | `define`, for your own feeds of several sources                        |
| `YouTube`  | `rss`, `dataAPI`, `hideShorts`, `hideLiveStreams`                      |
| `Spotify`  | `api`                                                                  |
| `Format`   | `rss`, `json`, `matter`, `define`                                      |
| `Step`     | `filter`, `transform`, `transformFeed`, `define`, `defineFeed`         |
| `Backend`  | `fallback`, `loadBalancer`                                             |
| `Store`    | `memory`, `d1` and its `schema`, `define`                              |
| `Provider` | `define`, for a source of your own                                     |
| `Plugin`   | `define`, for a plugin with several providers, steps, formats or feeds |

## engine

`Engine.create({ plugins, store, fetch?, now?, limit? })` builds an engine. `plugins` add providers,
steps, formats and feeds; `store` keeps sources between restarts; `limit` caps the items per feed
(50 by default). `fetch` replaces the platform's `fetch`, for tests.

```ts
import { Engine, Format, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [YouTube.rss(), Format.rss()],
})

const source = await engine.open("youtube", "@3blue1brown")
const { body, contentType, live } = await engine.render(source, "rss.xml", selfUrl)
```

| Method                                          | What it does                                          |
| ----------------------------------------------- | ----------------------------------------------------- |
| `open(provider, ref, { maxAge, beforeCreate })` | a source's feed, added and fetched on first use       |
| `openPath(path, options)`                       | the same, from a path or any supported link           |
| `locate(link)`                                  | the feed path for any supported link                  |
| `refresh(source)`                               | fetches a source again and runs its steps             |
| `feed(id, options)`                             | a custom feed from `Feed.define()`                    |
| `render(target, file, selfUrl)`                 | one format's body and content type                    |
| `providers`, `formats`, `feeds`                 | what the plugins registered                           |
| `live(file)`                                    | whether a format renders differently on every request |
| `effect`                                        | the same engine with Effect values                    |

`maxAge` refreshes a source when its feed is older than that many milliseconds. `beforeCreate` runs
right before a new source is saved, so you can throw to limit it. without `maxAge`, reads never
fetch upstream unless a source has never been fetched.

## server

`Server.handler(engine, { basePath, refreshAfter, maxAge })` turns an engine into a fetch handler, so
it runs on bun, deno, node, cloudflare workers or inside hono:

```ts
import { Server } from "everyrss"

const feeds = Server.handler(engine)

Bun.serve({ fetch: feeds }) // bun
export default { fetch: feeds } // cloudflare workers
app.all("*", (context) => feeds(context.req.raw)) // hono
```

it serves `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`, such as
`/youtube/@3blue1brown/feed.json`, `/feeds/{id}` for feeds from `Feed.define()`, and `/?url={link}`,
which redirects any supported link to its feed. responses carry etags and answer conditional
requests with `304`. feeds older than `refreshAfter` (15 minutes) refresh when read; readers and
cdns may cache responses for `maxAge` (900 seconds).

## feed

`Feed.define({ id, title, sources, steps, limit, description, link, image })` merges sources into one
feed, newest first. `sources` takes feed paths such as `youtube/@3blue1brown` or any link a provider
supports. `steps` run on this feed only, after each source's own steps.

```ts
import { Feed } from "everyrss"

Feed.define({
  id: "science",
  title: "Science",
  description: "Channels worth watching",
  sources: ["youtube/@veritasium", "https://www.youtube.com/@3blue1brown"],
  limit: 20,
})

const feed = await engine.feed("science")
```

## youtube

two providers, so you choose how to reach youtube. both serve the same `/youtube/…` feeds.

```ts
YouTube.rss() // public feeds, no key, the latest 15 videos per list
YouTube.dataAPI({ apiKey }) // the data api, 50 per list, with durations and live status
YouTube.rss({ lists: ["videos"] }) // long-form videos only, in fewer requests
```

`YouTube.hideShorts()` drops shorts; `{ unknown: "drop" }` also drops youtube items it can't
classify. `YouTube.hideLiveStreams()` drops upcoming and live streams and their recordings;
`{ replays: "keep" }` keeps the recordings.

```ts
import { Engine, Format, Step, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [YouTube.rss(), YouTube.hideShorts(), YouTube.hideLiveStreams(), Format.rss()],
})
```

## spotify

`Spotify.api({ clientId, clientSecret, market })` reads shows through the spotify web api, with an
app's client credentials. `market` is a two-letter country code for catalog availability, `US` by
default. show and episode links both work. unchanged shows cost nothing to refresh: spotify answers
with `304 Not Modified` by etag.

```ts
import { Spotify } from "everyrss"

Spotify.api({
  clientId: process.env.SPOTIFY_CLIENT_ID!,
  clientSecret: process.env.SPOTIFY_CLIENT_SECRET!,
  market: "US",
})
```

## format

`Format.rss()`, `Format.json()` and `Format.matter()` each take `{ limit }` to cap their items. the
first format installed is the default, served when a feed address has no file name.

- `rss.xml`: rss 2.0
- `feed.json`: json feed 1.1, with each item's kind and duration under `_everyrss`
- `matter.xml`: rss for matter, which only picks up new items when the build date changes

```ts
import { Format } from "everyrss"

Format.rss({ limit: 20 })
Format.define({
  file: "titles.txt",
  contentType: "text/plain; charset=utf-8",
  render: (feed) => feed.items.map((item) => item.title).join("\n"),
})
```

## step

steps run after every refresh, in order. return `null` from `Step.transform()` to drop an item.

```ts
import { Step } from "everyrss"

Step.filter((item) => item.duration === null || item.duration > 10 * 60_000)
Step.transform((item) => ({ ...item, title: item.title.trim() }))
Step.transformFeed((items) => items.slice(0, 20)) // the whole feed at once
```

a version saves each item's result, so expensive checks run once per item. `freshFor` recomputes it
after that many milliseconds, and `appliesTo` limits a step to some sources.

```ts
Step.filter(async (item) => isAboutProgramming(item.title), {
  id: "programming",
  version: "1",
  freshFor: 7 * 86_400_000,
  appliesTo: (source) => source.provider === "youtube",
})
```

`Step.define(step)` and `Step.defineFeed(step)` wrap a step of your own into a plugin.

## backend

`Backend.fallback()` and `Backend.loadBalancer()` combine backends for the same provider into one,
and nest inside each other:

```ts
import { Backend, YouTube } from "everyrss"

Backend.fallback([
  YouTube.rss(),
  Backend.loadBalancer([YouTube.dataAPI({ apiKey: keyA }), YouTube.dataAPI({ apiKey: keyB })]),
])
```

`fallback` tries backends in order; `loadBalancer` starts each request with the next backend. both
move on when a backend is down, rate limited or failing upstream, and stop when a channel doesn't
exist or the input is wrong. a rate-limited backend is skipped until it asked to come back. options:
`retryCount` (0–3, retries the whole chain), `retryDelay` (ms, doubling), `timeout` per attempt (8s)
and `budget` for the chain (20s).

## store

`Store.memory()` keeps everything in memory, for scripts and tests. `Store.d1(db)` keeps sources and
saved step results in sqlite through d1's interface: pass cloudflare d1 directly, or wrap
`bun:sqlite` or libsql in `prepare`, `bind`, `all`, `run` and `batch`. create its tables with
`Store.schema`.

```ts
import { Store } from "everyrss"

const store = Store.d1(env.DB, {
  // Extra columns of your own, and a condition for rows still available.
  columns: (source) => ({ insert: { reads: 0 }, update: { reads: 0 } }),
  available: "removed_at IS NULL",
})
```

for anything else, `Store.define()` takes six async functions: `getAlias`, `putAlias`, `getSource`,
`putSource`, `getResults` and `putResults`.

```ts
Store.define({
  getAlias: async (alias) => db.alias(alias),
  putAlias: async (alias, id) => db.putAlias(alias, id),
  getSource: async (id) => db.source(id),
  putSource: async (source) => db.putSource(source),
  getResults: async (keys) => db.results(keys),
  putResults: async (entries) => db.putResults(entries),
})
```

## provider

`Provider.define()` adds a source, written as async functions. its `id` is the first part of its feed
addresses: `/articles/{ref}`.

```ts
import { Provider } from "everyrss"

Provider.define({
  id: "articles",
  matches: (url) => url.hostname === "example.com",
  ref: (url) => url.pathname.slice(1) || undefined,
  url: (ref) => new URL(`https://example.com/${ref}`),
  resolve: async (url, { get }) => ({ key, url: url.href, name, image: null }),
  fetch: async (source, { get }) => ({ items }),
})
```

throw an everyrss error, such as `new NotFound({ message })` or `new RateLimited({ message, retryAfter })`,
to choose what readers and `Backend.fallback()` see; anything else becomes an `UpstreamError`.
`get(url, headers)` uses the engine's http client, which `Engine.create({ fetch })` can replace in
tests.

`fetch` gets the items the last refresh kept and its validators, such as etags, for conditional
requests. return `notModified: true` when upstream says nothing changed, `removed` for items upstream
confirmed are gone, and `validators` to keep for next time.

## plugin

`Plugin.define({ id, providers, steps, feedSteps, formats, feeds })` bundles several of these into
one plugin, for a source with its own steps and formats, or for everything your app adds.

```ts
import { Plugin } from "everyrss"

Plugin.define({
  id: "mine",
  providers: [articles], // the objects you pass to Provider.define()
  steps: [noAds], // the objects you pass to Step.define()
  formats: [titlesText], // the objects you pass to Format.define()
})
```

## errors

failures reject with everyrss errors, each with a `message`, so you can pick a status or branch on
`_tag`:

```ts
import { NotFound, RateLimited } from "everyrss"

try {
  await engine.open("youtube", "@nope")
} catch (error) {
  if (error instanceof NotFound) return new Response(error.message, { status: 404 })
  if (error instanceof RateLimited)
    return new Response(error.message, {
      status: 429,
      headers: { "retry-after": String(Math.ceil(error.retryAfter / 1000)) },
    })
  throw error
}
```

- `InvalidInput`: the call was wrong, such as a missing option
- `NotFound`: an unknown provider, format, channel or show
- `RateLimited`: upstream asked us to wait, with `retryAfter` in milliseconds
- `Unavailable`: upstream is down or paused
- `UpstreamError`: upstream answered with something unexpected
- `StorageError`: the store failed

`retryAfter(header, now)` turns a `Retry-After` header into milliseconds.

## everyrss/effect

everything above uses promises, so you don't need effect to use everyrss. the engine is written with
[effect](https://effect.website), and `everyrss/effect` has the same namespaces for effect programs:

```ts
import { Effect } from "effect"
import { Engine, Format, Server, Store, YouTube } from "everyrss/effect"

const engine = Engine.create({ store: Store.memory(), plugins: [YouTube.rss(), Format.rss()] })
const serve = Server.handler(engine)

export default { fetch: (request: Request) => Effect.runPromise(serve(request)) }
```

- `Engine.create()` returns an engine whose methods return effects with typed errors.
- `Server.handler()` takes a `Request` and returns an effect of the `Response`.
- `Step`, `Provider` and `Plugin` take effect callbacks; `Store` is the effect store interface.
- `Http.fetch()` builds the http client an effect engine can take.

`YouTube`, `Spotify`, `Format`, `Feed` and `Backend` are the same in both.

---

source: [github.com/vimtor/everyrss](https://github.com/vimtor/everyrss)
