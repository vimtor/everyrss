# everyrss docs

build rss, atom and json feeds from youtube channels and playlists, spotify shows, apple podcasts,
twitch channels and anything else you write a plugin for. [everyrss.com](https://everyrss.com) is a free public instance built with this package, and
[its code](https://github.com/vimtor/everyrss/tree/main/packages/web) is one example of what you can
make.

## install

```sh
npm install everyrss
```

it ships as esm for node, bun, deno and cloudflare workers.

## quick start

```ts
import { ApplePodcasts, Engine, Feed, Filter, Format, Spotify, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss(),
    Spotify.api({ clientId, clientSecret }),
    ApplePodcasts.api(),
    YouTube.hideShorts(),
    Filter.items((item) => !item.title.includes("#ad")),
    Feed.define({
      id: "science",
      title: "Science",
      sources: ["youtube/veritasium", "https://www.youtube.com/@3blue1brown"],
    }),
    Format.rss(),
    Format.json(),
  ],
})

// One source's feed, added and fetched on first use:
const source = await engine.open("youtube", "3blue1brown")
const { body } = await engine.render(source, "rss.xml", selfUrl)

// Your own feed of several sources:
const science = await engine.feed("science")
await engine.render(science, "feed.json", selfUrl)
```

everything comes from `everyrss` as a namespace per concept. methods return promises, and failures
reject with [everyrss errors](#errors) you can check with `instanceof`.

| Namespace       | What's there                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `Engine`        | `create`                                                                                              |
| `Server`        | `handler`, a fetch handler for bun, workers, node or hono; `mcp`, an mcp server over http             |
| `Feed`          | `define`, for your own feeds of several sources                                                       |
| `YouTube`       | `rss`, `dataAPI`, `page`, `durations`, `hideShorts`, `hideUpcoming`, `hideLiveStreams`, `transcripts` |
| `Spotify`       | `api`, `embed`                                                                                        |
| `ApplePodcasts` | `api`, `page`                                                                                         |
| `Twitch`        | `api`, `gql`                                                                                          |
| `Format`        | `rss`, `json`, `atom`, `markdown`, `ical`, `matter`, `define`                                         |
| `Filter`        | `items`, `duration`, `language`, `duplicates`                                                         |
| `Transform`     | `items`, `feed`, `chapters`, `pace`                                                                   |
| `Step`          | `define`, for a step of your own                                                                      |
| `Backend`       | `fallback`, `split`                                                                                   |
| `Store`         | `memory`, `sqlite`, `d1`, `durableObject`, `kv`, `postgres`, `schema`, `postgresSchema`, `define`     |
| `Provider`      | `define`, for a source of your own                                                                    |
| `Plugin`        | `define`, for a plugin with several providers, steps, formats or feeds                                |

[`everyrss/ai`](#ai) has steps that ask an ai model about each item,
[`everyrss/testing`](#everyrss-testing) has fake http for plugin tests, and
[`everyrss/effect`](#everyrss-effect) the same namespaces for effect programs.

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

const source = await engine.open("youtube", "3blue1brown")
const { body, contentType, live } = await engine.render(source, "rss.xml", selfUrl)
```

| Method                                          | What it does                                          |
| ----------------------------------------------- | ----------------------------------------------------- |
| `open(provider, ref, { maxAge, beforeCreate })` | a source's feed, added and fetched on first use       |
| `openPath(path, options)`                       | the same, from a path or any supported link           |
| `locate(link)`                                  | the feed path for any supported link                  |
| `refresh(source)`                               | fetches a source again and runs its steps             |
| `feed(id, options)`                             | a custom feed from `Feed.define()`                    |
| `render(target, file, selfUrl, { query })`      | one format's body and content type                    |
| `providers`, `formats`, `feeds`                 | what the plugins registered                           |
| `live(file)`                                    | whether a format renders differently on every request |
| `effect`                                        | the same engine with Effect values                    |

`maxAge` refreshes a source when its feed is older than that many milliseconds. `beforeCreate` runs
right before a new source is saved, so you can throw to limit it. without `maxAge`, reads never
fetch upstream unless a source has never been fetched. `query` applies a request's
[filters](#filters) when you serve feeds yourself.

## server

`Server.handler(engine, { basePath, refreshAfter, maxAge, filters })` turns an engine into a fetch handler, so
it runs on bun, deno, node, cloudflare workers or inside hono:

```ts
import { Server } from "everyrss"

const feeds = Server.handler(engine)

Bun.serve({ fetch: feeds }) // bun
export default { fetch: feeds } // cloudflare workers
app.all("*", (context) => feeds(context.req.raw)) // hono
```

it serves `/{provider}/{ref}` and `/{provider}/{ref}/{format file}`, such as
`/youtube/3blue1brown/feed.json`, `/feeds/{id}` for feeds from `Feed.define()`, and `/?url={link}`,
which redirects any supported link to its feed. responses carry etags and answer conditional
requests with `304`. feeds older than `refreshAfter` (15 minutes) refresh when read; readers and
cdns may cache responses for `maxAge` (900 seconds). `filters: true` lets readers add
[filters](#filters) to feed addresses (off by default).

examples: [custom-feed](https://github.com/vimtor/everyrss/tree/main/examples/custom-feed) (hono),
[node](https://github.com/vimtor/everyrss/tree/main/examples/node),
[deno](https://github.com/vimtor/everyrss/tree/main/examples/deno),
[vercel](https://github.com/vimtor/everyrss/tree/main/examples/vercel) and
[nextjs](https://github.com/vimtor/everyrss/tree/main/examples/nextjs).

### filters

| parameter              | what it does                                                         |
| ---------------------- | -------------------------------------------------------------------- |
| `?include=word1,word2` | keeps the items whose title or description contains any of the words |
| `?exclude=word1,word2` | drops the items whose title or description contains any of the words |
| `?min=10m`             | keeps the items at least 10 minutes long                             |
| `?max=1h30m`           | keeps the items at most an hour and a half long                      |
| `?since=7d`            | keeps the items published in the last 7 days                         |
| `?order=oldest`        | the oldest items the feed holds first; `newest` is the default       |
| `?limit=10`            | the first 10 items, still capped by the format's own limit           |

matching ignores case and is a plain substring. durations and spans are seconds (`90`) or weeks,
days, hours, minutes and seconds (`90s`, `10m`, `1h30m`, `12h`, `7d`, `2w`), inclusive, and
items with no known duration are kept. `since` counts back from when the feed is rendered.
parameters combine in the order above, whatever order the address gives them, so
`?order=oldest&limit=10` is the oldest 10 items. feeds hold their latest items (50 by default), so
the oldest is the oldest of those, not a source's first ever. unknown parameters are ignored, and a
`min`, `max` or `since` that isn't a duration, an `order` other than `newest` or `oldest`, or a
`limit` that isn't a positive whole number, is an `InvalidInput` (`400`).

if you cache feeds by address yourself, key them with `Server.filterQuery(url.searchParams)`: the
filters in a fixed order and nothing else, so `?x=1` can't skip your cache.

## feed

`Feed.define({ id, title, sources, steps, limit, description, link, image })` merges sources into one
feed, newest first. `sources` takes feed paths such as `youtube/3blue1brown` or any link a provider
supports. `steps` run on this feed only, after each source's own steps.

```ts
import { Feed } from "everyrss"

Feed.define({
  id: "science",
  title: "Science",
  description: "Channels worth watching",
  sources: ["youtube/veritasium", "https://www.youtube.com/@3blue1brown"],
  limit: 20,
})

const feed = await engine.feed("science")
```

when the same episode is in several sources, add `Filter.duplicates()` to `steps`, such as
`steps: [Filter.duplicates({ prefer: ["spotify"] })]`.

## youtube

three providers, so you choose how to reach youtube. all serve the same `/youtube/…` feeds.

```ts
YouTube.rss() // public feeds, no key, the latest 15 videos per list
YouTube.dataAPI({ apiKey }) // the data api, 50 per list, with durations and live status
YouTube.page() // youtube's own pages, no key, with durations and live status; best as a fallback
YouTube.rss({ lists: ["videos"] }) // long-form videos only, in fewer requests
```

playlists work with all three: `/youtube/{playlist ID}` serves a playlist's videos. `YouTube.rss()`
tells shorts by their `/shorts/` links, `YouTube.dataAPI()` by a duration of three minutes or
less and `YouTube.page()` by what youtube says about each video; the data api and the pages know
which items are livestreams.

`YouTube.page()` reads a channel's videos, shorts and live tabs, or a playlist's page. the tabs show
lengths and live badges but no dates ("3 days ago"), so each video a feed doesn't have yet is looked
up once on the player endpoint youtube's own pages use, for its publication time to the second, its
description and live status: one request per new video, up to 15 per refresh, from as far down each
list as a public feed goes. a new feed starts with up to 15 of the newest videos and gains each new
video from then on; older videos aren't added after the fact. videos a feed already has keep what
another backend said about them, apart from a length they didn't have and a stream that started or
ended. members-only videos are left out, as the feeds and the data api leave them out. it isn't an
official api, so youtube can change it, and servers may get a consent page or a captcha instead,
which fail upstream so a fallback moves on. it works best as a fallback:

```ts
import { Backend, YouTube } from "everyrss"

Backend.fallback([YouTube.rss(), YouTube.dataAPI({ apiKey }), YouTube.page()])
```

items are the same whichever backend made them: key, link, title, description, author, kind and date
match to the second. the feeds have no durations, and the backends point at different thumbnail
sizes or hosts. everyrss.com falls back to the pages after the data api, and right after the feeds
where it has no key.

`YouTube.hideShorts()` drops shorts; `{ unknown: "drop" }` also drops youtube items it can't
classify. `YouTube.hideUpcoming()` drops premieres and streams that haven't started, until they do.
`YouTube.hideLiveStreams()` drops upcoming and live streams and their recordings;
`{ replays: "keep" }` keeps the recordings. both need to know an item's live status: the data api
and `YouTube.page()` say it, and with `YouTube.rss()`, so does `YouTube.durations()` installed
before them.

```ts
import { Engine, Format, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [YouTube.rss(), YouTube.hideShorts(), YouTube.hideLiveStreams(), Format.rss()],
})
```

`YouTube.durations({ apiKey })` fills in the durations public feeds leave out, so `?min=` and
`?max=` work on them: one data api quota unit per 50 new videos, saved, and videos that already
have one cost nothing. a failed lookup leaves durations unknown until the next refresh. the same
call marks premieres and streams that haven't ended with `metadata.youtube.liveStatus` (`upcoming`
or `live`) and their scheduled start, and looks them up again each refresh until they have a
duration.

`YouTube.transcripts({ freshFor })` appends each video's transcript to its content, from its own
captions or auto-generated ones. it needs no key, saves each transcript so a video is fetched once,
and leaves videos without captions as they were. it takes one or two requests per video.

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

`Spotify.embed()` needs no key: it reads a show's public embed page, the player sites put on their
pages. that page has only the newest episode, without its description or language, and it isn't an
official api, so spotify can change it. its 30-second preview isn't added as an enclosure. it works
best as a fallback behind the api: the engine keeps episodes between refreshes, so feeds keep
growing while the api fails, and episodes a feed already has keep what the api said about them.

```ts
import { Backend, Spotify } from "everyrss"

Backend.fallback([Spotify.api({ clientId, clientSecret }), Spotify.embed()])
```

on its own, a new feed starts with one episode and gains each new one from then on. everyrss.com
uses the fallback, and `Spotify.embed()` alone where it has no credentials.

## apple podcasts

`ApplePodcasts.api()` reads a show through apple's public lookup api, then its own public rss feed:
no key, and both show and episode links work. episodes keep their audio enclosure, duration, the
feed's language and its chapters (`psc:chapters` inline, or a `podcast:chapters` file), so feeds
play in podcast apps. shows without a public feed are not found.

`ApplePodcasts.page()` needs neither the lookup nor the show's feed: it reads a show's public pages
on podcasts.apple.com. the episodes page lists the 25 newest episodes, and each new episode's own
page gives its link and show notes, at most 10 a refresh. episodes keep the feed's guid, link, show
notes, date, duration and audio, so they're the same items `ApplePodcasts.api()` makes, apart from
artwork apple copies to its own servers, the audio's size, chapters and sometimes the title, which
apple takes from `itunes:title`. subscriber-only episodes are left out. it isn't an official
api, so apple can change it. it works best as a fallback behind the api, for when apple's lookup or
the show's own feed fails: episodes a feed already has, by guid or by audio file, keep what the
feed said about them, and the feed's version replaces any it added once it's back.

```ts
import { ApplePodcasts, Backend } from "everyrss"

Backend.fallback([ApplePodcasts.api(), ApplePodcasts.page()])
```

everyrss.com uses the fallback.

## twitch

`Twitch.api({ clientId, clientSecret, include })` reads channels through the twitch helix api, with
an app's client credentials. it lists a channel's past broadcasts; `include: ["highlights", "clips"]`
fetches those too. `twitch.tv/{login}` and `twitch.tv/{login}/videos` both work.

```ts
import { Twitch } from "everyrss"

Twitch.api({
  clientId: process.env.TWITCH_CLIENT_ID!,
  clientSecret: process.env.TWITCH_CLIENT_SECRET!,
})
```

`Twitch.gql({ include })` needs no key: it asks the graphql api twitch.tv's own pages use, with
their public client id. it lists the same videos and clips as the helix api (50 of each list, clips
by most viewed), as the same items, except that clip thumbnails come from another address. it isn't
an official api, so twitch can change it or start asking for its integrity check, and then it fails
upstream. as a fallback behind the helix api, clips a feed already has keep what the api said about
them.

```ts
import { Backend, Twitch } from "everyrss"

Backend.fallback([Twitch.api({ clientId, clientSecret }), Twitch.gql()])
```

everyrss.com uses the fallback, and `Twitch.gql()` alone where it has no credentials.

## format

each format takes `{ limit }` to cap its items. the first format installed is the default, served
when a feed address has no file name. every format carries each item's `image` and the feed's own
where it has a place for them: `media:thumbnail` and `itunes:image` in rss, `media:thumbnail` and
`icon` in atom, `image` and `icon` in json feed, an image in markdown and rfc 7986's `IMAGE` in
icalendar.

- `Format.rss()`, `rss.xml`: rss 2.0, with `itunes:duration` and an `<enclosure>` for items with
  `metadata.enclosure` (`{ url, type?, length? }`). `metadata.chapters` become
  [podlove simple chapters](https://podlove.org/simple-chapters/) (`psc:chapters`), and a chapters
  file a podcast links (`metadata.podcastChapters`, `{ url, type? }`) a `podcast:chapters` tag
- `Format.json()`, `feed.json`: json feed 1.1, with each item's kind, duration and metadata, such as
  its chapters, under `_everyrss`
- `Format.atom()`, `atom.xml`: atom 1.0, with enclosures as `rel="enclosure"` links and chapters as
  `psc:chapters`
- `Format.markdown()`, `feed.md`: compact markdown for llms and agents, with html stripped and
  chapters listed
- `Format.ical()`, `calendar.ics`: icalendar, one event per item from its publish date for its
  duration (an hour when unknown); youtube premieres start at their scheduled time
- `Format.matter()`, `matter.xml`: rss for matter, which only picks up new items when the build
  date changes

```ts
import { Format } from "everyrss"

Format.rss({ limit: 20 })
Format.define({
  file: "titles.txt",
  contentType: "text/plain; charset=utf-8",
  render: (feed) => feed.items.map((item) => item.title).join("\n"),
})
```

## filter

filters drop items. they run after every refresh, in the order plugins are installed, along with
[transforms](#transform).

```ts
import { Filter } from "everyrss"

Filter.items((item) => item.duration === null || item.duration > 10 * 60_000)
Filter.duration({ min: "10m", max: "2h" }) // seconds, or "90s", "10m", "1h30m"; inclusive
Filter.language({ allow: ["en", "es"] })
Filter.duplicates({ prefer: ["youtube"] }) // the same item from several sources, kept once
```

`Filter.items()` keeps the items its callback returns true for, and takes the
[step options](#step). `Filter.duration()` keeps items whose provider doesn't report a duration.
`Filter.language()` uses the language a provider reports, or detects it from the title and
description; items it can't tell are kept. `Filter.duplicates()` drops copies with the same link,
enclosure or title (published within `window`, 3 days by default), keeping the earliest unless
`prefer` lists provider ids. it runs on the whole feed, so use it in a custom feed's `steps`.

## transform

transforms change items. return `null` from `Transform.items()` to drop an item.

```ts
import { Transform } from "everyrss"

Transform.items((item) => ({ ...item, title: item.title.trim() }))
Transform.feed((items) => items.slice(0, 20)) // the whole feed at once
Transform.chapters() // "0:00 Intro" lines in descriptions become chapters
Transform.pace({ max: 5, per: "1d" }) // a sudden flood of new items appears 5 a day
```

`Transform.items()` takes the [step options](#step). `Transform.feed()` runs after the item steps,
on each source's feed, or on a custom feed's merged items when it's in that feed's `steps`. its
callback gets the items, their sources and the engine's http client and clock, the way providers
do: `(items, sources, { get, now })`.

`Transform.chapters()` reads chapters from descriptions the way youtube does: lines that start with
a timestamp (`0:00 Intro`, `12:34 Topic`, `1:02:03 Outro`), the first at 0:00, at least three,
each later than the last. they go in `item.metadata.chapters` as `[{ start, title }]`, with `start`
in milliseconds, unless the item already has chapters. `Chapter` is their type.

`Transform.pace({ max, per })` drips a sudden flood of new items into a feed instead of showing
them all at once, such as a podcast uploading its 87-episode back catalog to spotify again, with new
ids and new dates. once more than `max` (5) new items arrive within `per` (`"1d"`, in seconds or a
string such as `"12h"`), the rest wait and appear at that rate, newest first, with their own dates.
while the flood lasts, newer items go first; once it's over, new items show right away. a source's
first fetch, and the items a feed had when the step was added, are never held back, and a source
that usually publishes more gets twice its busiest `per`. it keeps what it saw in the store, for
each source; in a custom feed's `steps` it paces each source on its own. items wait as long as the
source keeps them, up to its provider's `retain`. everyrss.com uses it.

## step

filters and transforms are steps. a version saves each item's result, so expensive checks run once
per item. `freshFor` recomputes it after that many milliseconds, and `appliesTo` limits a step to
some sources. `Filter.items()` and `Transform.items()` take them, with an `id`:

```ts
import { Filter } from "everyrss"

Filter.items(async (item) => isAboutProgramming(item.title), {
  id: "programming",
  version: "1",
  freshFor: 7 * 86_400_000,
  appliesTo: (source) => source.provider === "youtube",
})
```

`Step.define(step)` wraps a step of your own into a plugin: an `id` and
`apply(item, source, context)`, with the same options. it can also take `save(result, item)`,
returning false for results that should apply now but run again next refresh, such as a video's
before it premieres. [a step](#a-step) writes one.

## ai

`everyrss/ai` has steps that ask an ai model about each item, on the
[ai sdk](https://ai-sdk.dev). install `ai` and a provider package next to everyrss:

```sh
npm install everyrss ai @ai-sdk/openai
```

`AI.filter()` keeps the items that match `keep`, a description in plain words:

```ts
import { openai } from "@ai-sdk/openai"
import { Engine, Format, Store, YouTube } from "everyrss"
import { AI } from "everyrss/ai"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss(),
    YouTube.transcripts(),
    AI.filter({ model: openai("gpt-6-astra"), keep: "videos about cooking, not reactions" }),
    Format.rss(),
  ],
})
```

`model` is any ai sdk language model, or a model id string such as `"openai/gpt-6-astra"` that the
ai sdk resolves through ai gateway. a [decision model](https://ai-sdk.dev/docs/ai-sdk-core/decisions)
answers each item with a probability instead of yes or no, and the filter keeps items at or above
`threshold` (0.5 by default). language models only say yes or no, so `threshold` doesn't apply to
them.

```ts
AI.filter({
  model: openai.decisionModel("gpt-6-luna"),
  keep: "talks about Rust or Go",
  threshold: 0.8,
})
```

`AI.transform()` rewrites an item's `title` or `description` with a prompt, such as to summarise
or translate it. it needs a language model, and throws `InvalidInput` for a decision model.

```ts
AI.transform({
  model: openai("gpt-6-astra"),
  field: "description",
  prompt: "Summarise in two sentences",
})
AI.transform({ model: openai("gpt-6-astra"), field: "title", prompt: "Translate to Spanish" })
```

both send about 20 items per call (`batch` changes it), with each item's title, author,
description, duration, kind and, after `YouTube.transcripts()`, transcript, trimmed to a few
thousand characters. answers are saved per item, so each item is asked about once; changing the
model, `keep`, `threshold`, `field` or `prompt` asks again. steps run in order, so put them
after the steps whose output they should read.

when the model gives no answer for an item, such as when a call fails or the model refuses,
`AI.filter()` holds the item back and asks about it again on the next refresh: feed readers keep
items they've already shown, so showing an item and filtering it out later wouldn't work.
`AI.transform()` leaves such an item as it was until then. failures never fail a refresh; pass
`onError` to log them. `appliesTo` limits either step to some sources. they're plugins, so they
work with [`everyrss/effect`](#everyrss-effect) too.

## backend

`Backend.fallback()` and `Backend.split()` combine backends for the same provider into one,
and nest inside each other:

```ts
import { Backend, YouTube } from "everyrss"

Backend.fallback([
  YouTube.rss(),
  Backend.split([YouTube.dataAPI({ apiKey: keyA }), YouTube.dataAPI({ apiKey: keyB })]),
])
```

`fallback` tries backends in order; `split` starts each request with the next backend. both
move on when a backend is down, rate limited or failing upstream, and stop when a channel doesn't
exist or the input is wrong. a rate-limited backend is skipped until it asked to come back, and
when every backend is, the chain fails with `RateLimited` until the first is back. options:
`retryCount` (0–3, retries the whole chain), `retryDelay` (ms, doubling), `timeout` per attempt (8s)
and `budget` for the chain (20s).

## store

the store keeps sources and saved step results between restarts.

- `Store.memory()`: in memory, for scripts and tests
- `Store.sqlite(db)`: a `bun:sqlite`, `better-sqlite3` or `node:sqlite` database; creates its
  tables if they're missing
- `Store.d1(db)`: cloudflare d1, or anything with `prepare`, `bind`, `all`, `run` and `batch`;
  create its tables with `Store.schema`
- `Store.durableObject(ctx.storage.sql)`: a sqlite-backed durable object's storage; run
  `ctx.storage.sql.exec(Store.schema)` in its constructor
- `Store.kv(namespace)`: workers kv, or anything with `get`, `put`, `delete` and `list`;
  eventually consistent
- `Store.postgres(query)`: postgres through your driver, given a function that runs one
  parameterized query and returns its rows; create its tables with `Store.postgresSchema`

```ts
import { Database } from "bun:sqlite"
import postgres from "postgres"
import { Store } from "everyrss"

Store.sqlite(new Database("everyrss.db"))

const sql = postgres(process.env.DATABASE_URL!)
Store.postgres((text, values) => sql.unsafe(text, values))

Store.d1(env.DB, {
  // Extra columns of your own, and a condition for rows still available.
  columns: (source) => ({ insert: { reads: 0 }, update: { reads: 0 } }),
  available: "removed_at IS NULL",
})
```

`Store.sqlite` and `Store.postgres` take the same `{ columns, available }` as `Store.d1`. for anything
else, `Store.define()` takes six async functions: `getAlias`, `putAlias`, `getSource`,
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

## writing a plugin

a plugin is an object with an `id` and any of `providers`, `steps`, `feedSteps`, `formats` and
`feeds`. this one turns a blog's json api into feeds, adds each post's full text and serves a
plain-text format, then tests it without the network.

### a provider

a provider is where items come from. its `id` is the first segment of its feed paths, so this one
serves `/blog/{ref}`. `matches` says which links are its own, `ref` turns a link into the path's
second segment when it can without a request, and `url` turns that back into a link. `resolve`
finds the source a link points to when its feed is first opened, and its `key` is what the source
is saved under. `fetch` gets the latest items on every refresh.

```ts
import { NotFound, Provider } from "everyrss"
import type { Item } from "everyrss"

interface Post {
  readonly slug: string
  readonly title: string
  readonly summary: string
  readonly date: string
}

const blog: Provider.Provider = {
  id: "blog", // feeds are at /blog/{ref}, such as /blog/ada
  name: "Example Blog",
  retain: 100, // items kept per source, newest first, beyond the api's latest 20
  matches: (url) => url.hostname === "blog.example.com",
  // blog.example.com/ada names the author, so its feed path needs no request
  ref: (url) => /^\/([a-z0-9-]+)\/?$/.exec(url.pathname)?.[1],
  url: (ref) => new URL(`https://blog.example.com/${ref}`),
  resolve: async (url, { get }) => {
    const author = url.pathname.split("/")[1] ?? ""
    const response = await get(`https://blog.example.com/api/${author}.json`)
    if (response.status === 404) throw new NotFound({ message: "No such author" })
    const { name, avatar } = JSON.parse(response.text) as { name: string; avatar: string }
    return { key: author, url: `https://blog.example.com/${author}`, name, image: avatar }
  },
  fetch: async (source, { get }) => {
    const response = await get(`https://blog.example.com/api/${source.key}/posts.json`)
    const posts = JSON.parse(response.text) as Post[]
    return {
      items: posts.map((post): Item => ({
        key: `blog:${post.slug}`,
        url: `https://blog.example.com/${source.key}/${post.slug}`,
        title: post.title,
        description: post.summary,
        author: source.name,
        publishedAt: Date.parse(post.date),
        duration: null,
        image: null,
        kind: "post",
        metadata: {},
      })),
    }
  },
}
```

items need every field of `Item`: `key` is unique within the provider, `duration` is milliseconds
or `null`, and `metadata` is free-form json, such as `enclosure` for audio or `chapters`. the
engine keeps items `fetch` no longer returns, up to `retain`, so feeds outlive short upstream
windows. `get` goes through the engine's http client, so tests can answer it. throw an
[everyrss error](#errors) to choose the status readers see.

### a step

steps run on each item after every refresh, in the order plugins are installed; return `null` to
drop an item. a step without a `version` runs on every item on every refresh, so keep those cheap.
set a `version` for expensive work, such as a request or an ai call per item: each item's result is
saved and computed again only for new items, when the version changes or after `freshFor`
milliseconds. `save(result)` returning false applies a result without saving it, so it runs again
on the next refresh.

```ts
import { Filter, Step } from "everyrss"

const fullText: Step.Step = {
  id: "full-text",
  version: "1", // a request per post, so each result is saved
  appliesTo: (source) => source.provider === "blog",
  apply: async (item, _source, { get }) => {
    const page = await get(item.url)
    if (page.status !== 200) return item // kept as it was, and tried again next refresh
    const text = page.text
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
    return { ...item, description: text, metadata: { ...item.metadata, fullText: true } }
  },
  save: (result) => result?.metadata.fullText === true,
}

// Cheap checks need no version: they run on every refresh, in memory.
const noSponsored = Filter.items((item) => !item.title.startsWith("Sponsored:"))
```

`Filter.items()` and `Transform.items()` make a plugin from a callback on each item and take the
same `{ id, version, freshFor, appliesTo }`, and `Transform.feed()` one from a callback on the whole
feed; `Step.define(step)` wraps an object like `fullText`.

### a format

a format renders a feed as a file. `render` gets the feed, with its title, link, image, items,
sources and `now`, after the reader's [filters](#filters), and returns the body.

```ts
import { Format } from "everyrss"

const titles: Format.Format = {
  file: "titles.txt", // served at /blog/ada/titles.txt
  contentType: "text/plain; charset=utf-8",
  render: (feed) => feed.items.map((item) => `${item.title} ${item.url}`).join("\n"),
}
```

### the plugin

```ts
import { Plugin } from "everyrss"

export const blogPlugin = Plugin.define({
  id: "blog",
  providers: [blog],
  steps: [fullText],
  formats: [titles],
})
```

```ts
import { Engine, Format, Store } from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [blogPlugin, noSponsored, Format.rss()],
})
```

`Provider.define()`, `Step.define()` and `Format.define()` each make a plugin of one piece, when
that's all you need.

### testing it

```ts
import { expect, test } from "bun:test"
import { Format } from "everyrss"
import { reply, testEngine } from "everyrss/testing"

test("an author's posts become a feed, with their full text", async () => {
  const engine = testEngine({
    plugins: [blogPlugin, Format.rss()],
    routes: [
      [
        "https://blog.example.com/api/ada.json",
        reply(JSON.stringify({ name: "Ada", avatar: null })),
      ],
      [
        "https://blog.example.com/api/ada/posts.json",
        reply(
          JSON.stringify([{ slug: "hello", title: "Hello", summary: "Hi", date: "2026-12-01" }]),
        ),
      ],
      ["https://blog.example.com/ada/hello", reply("<p>Hello, world</p>")],
    ],
  })

  const source = await engine.open("blog", "ada")
  expect(source.feed?.[0]?.description).toBe("Hello, world")
  const { body } = await engine.render(source, "titles.txt", "https://feeds.example/blog/ada")
  expect(body).toBe("Hello https://blog.example.com/ada/hello")

  // The saved full text isn't fetched again.
  engine.requests.length = 0
  await engine.refresh(source)
  expect(engine.requests).toEqual(["GET https://blog.example.com/api/ada/posts.json"])
  await expect(engine.open("blog", "nobody")).rejects.toThrow("No such author")
})
```

`testEngine()` answers every request from `routes` and lists them in `requests`; see
[everyrss/testing](#everyrss-testing).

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
- `NotFound`: an unknown provider, format, channel, playlist or show
- `RateLimited`: upstream asked us to wait, with `retryAfter` in milliseconds
- `Unavailable`: upstream is down or paused
- `UpstreamError`: upstream answered with something unexpected
- `StorageError`: the store failed

`retryAfter(header, now)` turns a `Retry-After` header into milliseconds.

## everyrss/testing

`everyrss/testing` answers a provider's http from routes, so tests run without the network:

```ts
import { Format } from "everyrss"
import { reply, testEngine } from "everyrss/testing"

const engine = testEngine({
  plugins: [articles, Format.rss()],
  routes: [
    [/example\.com\/news$/, reply("<html>…</html>")],
    [/example\.com\/missing$/, reply("", 404)],
  ],
})

const source = await engine.open("articles", "news")
expect(engine.requests).toEqual(["GET https://example.com/news"])
```

a route is a url prefix or regexp and what it answers, or a function that returns a reply or
`undefined` to try the next one; unanswered requests get a 404. `testEngine()` returns the promise
engine with `requests`, `store`, `http` and `fetch` added. `fakeHttp(routes)` returns
`{ http, fetch, requests }`, for an effect engine's `http` or a promise engine's `fetch`.

## cli

`npx everyrss <link>` prints a link's feed from everyrss.com, so it needs no keys. it takes one
link, `--format` with any format the site serves (`rss.xml` by default), and the
[filters](#filters) as flags: `--include`, `--exclude`, `--min`, `--max`, `--since`, `--order` and
`--limit`.
`--server` or `EVERYRSS_URL` points it at your own instance.

```sh
npx everyrss youtube.com/@3blue1brown --format feed.json --limit 10
```

## mcp

add `https://everyrss.com/mcp` as a remote mcp server, so an assistant can find and read feeds. it
has two tools: `find_feed` (a link's feed path and its everyrss.com url in every format) and
`read_feed` (a feed's latest items as compact json, with the same [filters](#filters) as feed
addresses).

claude code:

```sh
claude mcp add --transport http everyrss https://everyrss.com/mcp
```

or in `.mcp.json`:

```json
{ "mcpServers": { "everyrss": { "type": "http", "url": "https://everyrss.com/mcp" } } }
```

opencode, in `opencode.json`:

```json
{ "mcp": { "everyrss": { "type": "remote", "url": "https://everyrss.com/mcp" } } }
```

to serve your own, mount `Server.mcp(engine, { baseUrl, origins, refreshAfter, beforeCall, beforeCreate })`
at a path such as `/mcp`: a fetch handler for mcp's streamable http transport, without sessions.
`find_feed` returns urls on the request's origin, or on `baseUrl`; browsers need their `Origin` in
`origins`; `beforeCall` and `beforeCreate` get each request, so you can throw to limit tool calls
and new sources.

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
- `Server.handler()` and `Server.mcp()` take a `Request` and return an effect of the `Response`.
- `Filter.items()`, `Transform.items()`, `Transform.feed()`, `Step`, `Provider` and `Plugin` take
  effect callbacks; `Store` is the effect store interface.
- `Http.fetch()` builds the http client an effect engine can take.

`YouTube`, `Spotify`, `ApplePodcasts`, `Twitch`, `Format`, `Feed` and `Backend` are the same in both,
and so are the other filters and transforms.

---

source: [github.com/vimtor/everyrss](https://github.com/vimtor/everyrss)
