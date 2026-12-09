# everyrss

Build RSS, Atom and JSON feeds from YouTube channels and playlists, Spotify shows, Twitch channels,
Apple Podcasts and anything else you write a plugin for: one source per feed, or your own mix.
[everyrss.com](https://everyrss.com) is a free public instance built with it, and
[its code](packages/web) is one example of what you can make.

## everyrss.com

```
https://everyrss.com/youtube/3blue1brown
https://everyrss.com/youtube/PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab
https://everyrss.com/spotify/2IqXAVFR4e0Bmyjsdc8QzF
https://everyrss.com/apple/1502871393
```

Free, with no accounts. Paste the address into any feed reader, podcast app or read-later app.

### Feeds

| Address                           | What it is                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/youtube/{handle or channel ID}` | A channel's long-form videos, without Shorts or livestreams. `/youtube/@{handle}` works too                                                        |
| `/youtube/{playlist ID}`          | A playlist's videos, newest first                                                                                                                  |
| `/spotify/{show ID}`              | A show's latest episodes, linking to Spotify                                                                                                       |
| `/apple/{show ID}`                | A podcast's latest episodes, with their audio enclosures                                                                                           |
| `/twitch/{login}`                 | A streamer's past broadcasts                                                                                                                       |
| `/{link}` or `/?url={link}`       | Redirects any YouTube, Spotify, Apple Podcasts or Twitch link to its feed: videos, playlists, `youtu.be`, episodes, shows, `/c/` and `/user/` URLs |

Putting `everyrss.com/` in front of a link works too: `everyrss.com/https://www.youtube.com/@3blue1brown`.

When a show suddenly adds dozens of items, such as its back catalog uploaded again, they appear a
few a day instead of all at once.

Add a file name for another format:

| File                | Format                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `rss.xml` (default) | RSS 2.0                                                                                               |
| `feed.json`         | [JSON Feed 1.1](https://jsonfeed.org), with each item's kind, duration and chapters under `_everyrss` |
| `feed.md`           | Markdown for LLMs and agents, with HTML stripped from descriptions                                    |
| `calendar.ics`      | [iCalendar](https://datatracker.ietf.org/doc/html/rfc5545), one event per item, to subscribe to       |
| `matter.xml`        | RSS for [Matter](https://getmatter.com), which only picks up new items when the build date changes    |
| `atom.xml`          | [Atom 1.0](https://www.rfc-editor.org/rfc/rfc4287)                                                    |

```
https://everyrss.com/youtube/3blue1brown/feed.json
https://everyrss.com/youtube/3blue1brown/feed.md
https://everyrss.com/youtube/3blue1brown/calendar.ics
https://everyrss.com/youtube/3blue1brown/matter.xml
https://everyrss.com/youtube/3blue1brown/atom.xml
```

Feeds list the latest 50 items, newest first, and link to the original video or episode. everyrss
doesn't host any media.

### Filters

Any feed address takes query parameters, applied when it's rendered:

| Parameter              | What it does                                                         |
| ---------------------- | -------------------------------------------------------------------- |
| `?include=word1,word2` | Keeps the items whose title or description contains any of the words |
| `?exclude=word1,word2` | Drops the items whose title or description contains any of the words |
| `?min=10m`             | Keeps the items at least 10 minutes long                             |
| `?max=1h30m`           | Keeps the items at most an hour and a half long                      |
| `?since=7d`            | Keeps the items published in the last 7 days                         |
| `?order=oldest`        | The oldest items the feed holds first; `newest` is the default       |
| `?limit=10`            | The first 10 items, still capped by the format's own limit           |

Matching ignores case and is a plain substring, so `?exclude=trailer` drops "Official trailer".
Durations and spans are seconds (`90`) or weeks, days, hours, minutes and seconds (`90s`, `10m`,
`1h30m`, `12h`, `7d`, `2w`), inclusive, and items with no known duration are kept. `since` counts
back from when the feed is rendered. Parameters combine in the order above, whatever order the
address gives them, so `?order=oldest&limit=10` is the oldest 10 items. Feeds hold their latest 50
items, so the oldest is the oldest of those, not a channel's first video. Unknown parameters are
ignored, and a `min`, `max` or `since` that isn't a duration, an `order` other than `newest` or
`oldest`, or a `limit` that isn't a positive whole number, is a `400`.

```
https://everyrss.com/youtube/3blue1brown?include=math,ai&limit=20
https://everyrss.com/youtube/3blue1brown?since=30d
https://everyrss.com/youtube/3blue1brown?order=oldest&limit=10
```

### Limits

- Feeds refresh about once an hour and may be cached for 15 minutes.
- Adding a channel, playlist or show nobody has used yet is limited per IP address. Reading feeds
  is only limited against abuse, at 1,000 uncached requests a minute per IP address.
- Feeds nobody reads for 30 days are removed, and come back the next time someone opens them.
- Errors: `404` unknown channel, playlist or show, `429` too many new feeds (see `Retry-After`),
  `503` new feeds paused or at capacity. Feeds that already exist keep working.

To report abuse or ask for a feed to be taken down, open an issue.

### MCP server

Add `https://everyrss.com/mcp` as a remote MCP server, so an assistant can find and read feeds:

| Tool        | What it does                                                                     |
| ----------- | -------------------------------------------------------------------------------- |
| `find_feed` | Finds a link's feed path and its everyrss.com URL in every format                |
| `read_feed` | Returns a feed's latest items as compact JSON, with the same [filters](#filters) |

Claude Code:

```sh
claude mcp add --transport http everyrss https://everyrss.com/mcp
```

Or in `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "everyrss": { "type": "http", "url": "https://everyrss.com/mcp" }
  }
}
```

OpenCode, in `opencode.json`:

```json
{
  "mcp": {
    "everyrss": { "type": "remote", "url": "https://everyrss.com/mcp" }
  }
}
```

Tool calls count toward the same [limits](#limits) as feeds. To serve your own, mount
`Server.mcp(engine)` at a path such as `/mcp`.

## CLI

```sh
npx everyrss youtube.com/@3blue1brown
npx everyrss https://youtu.be/aircAruvnKk --format feed.json --limit 10
npx everyrss "youtube.com/playlist?list=PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab"   # a playlist
npx everyrss open.spotify.com/show/2IqXAVFR4e0Bmyjsdc8QzF --include ai,startups
```

`bunx everyrss` and `deno run -A npm:everyrss` work too. The CLI asks everyrss.com for a link's
feed and prints it, so it needs no keys. It takes one link, `--format` with any format the site
serves (`rss.xml` by default), and the [filters](#filters) as flags: `--include`, `--exclude`,
`--min`, `--max`, `--since`, `--order` and `--limit`. Errors print the server's message and exit non-zero. To use your own instance, pass
`--server https://feeds.example.com` or set `EVERYRSS_URL`.

## Build your own feeds

```sh
npm install everyrss
```

```ts
import {
  ApplePodcasts,
  Engine,
  Feed,
  Filter,
  Format,
  Spotify,
  Store,
  Twitch,
  YouTube,
} from "everyrss"

const engine = Engine.create({
  store: Store.memory(),
  plugins: [
    YouTube.rss(),
    Spotify.api({ clientId, clientSecret }),
    Twitch.api({ clientId: twitchId, clientSecret: twitchSecret }),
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
    Format.atom(),
  ],
})

// One source's feed, added and fetched on first use:
const source = await engine.open("youtube", "3blue1brown")
const { body } = await engine.render(source, "rss.xml", selfUrl)

// Your own feed of several sources:
const science = await engine.feed("science")
await engine.render(science, "feed.json", selfUrl)
```

Everything comes from `everyrss` as a namespace per concept. Methods return Promises, and failures
reject with everyrss errors you can check with `instanceof`, such as `NotFound` or `RateLimited`.
`engine.refresh(source)` fetches a source again; or pass `{ maxAge }` to `open()` and `feed()` to
refresh stale sources when they're read. `engine.render(source, file, selfUrl, { query })` applies
a request's filters, such as `?include=` and `?limit=`, when you serve feeds yourself.

| Namespace       | What's there                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `Engine`        | `create`                                                                                              |
| `Server`        | `handler`: a Fetch handler for Bun, Workers, Node or Hono; `mcp`: an MCP server over HTTP             |
| `Feed`          | `define`, for your own feeds of several sources                                                       |
| `YouTube`       | `rss`, `dataAPI`, `page`, `durations`, `hideShorts`, `hideLiveStreams`, `hideUpcoming`, `transcripts` |
| `Spotify`       | `api`, `embed`                                                                                        |
| `ApplePodcasts` | `api`, `page`                                                                                         |
| `Twitch`        | `api`, `gql`                                                                                          |
| `Format`        | `rss`, `json`, `markdown`, `matter`, `ical`, `atom`, `define`                                         |
| `Filter`        | `items`, `duration`, `language`, `duplicates`                                                         |
| `Transform`     | `items`, `feed`, `chapters`, `pace`                                                                   |
| `Step`          | `define`, for a step of your own                                                                      |
| `Backend`       | `fallback`, `split`                                                                                   |
| `Store`         | `memory`, `d1`, `sqlite`, `durableObject`, `kv`, `postgres`, `schema`, `postgresSchema`, `define`     |
| `Provider`      | `define`, for a source of your own                                                                    |
| `Plugin`        | `define`, for a plugin with several providers, steps, formats or feeds                                |

[`everyrss/ai`](#ai) has steps that ask an AI model about each item,
[`everyrss/testing`](#testing-a-provider) has fake HTTP for plugin tests, and
[`everyrss/effect`](#effect) the same namespaces for Effect programs.

### Serve them

`Server.handler()` turns an engine into a Fetch handler, so it runs on Bun, Deno, Node, Cloudflare
Workers or inside Hono:

```ts
import { Server } from "everyrss"

const feeds = Server.handler(engine)

Bun.serve({ fetch: feeds }) // Bun
export default { fetch: feeds } // Cloudflare Workers
app.all("*", (c) => feeds(c.req.raw)) // Hono
```

It serves `/{provider}/{ref}` (`/youtube/3blue1brown`, `/youtube/3blue1brown/feed.json`),
`/feeds/{id}` for feeds from `Feed.define()`, and `/?url={link}`, which redirects any supported link
to its feed. Responses carry ETags, and feeds older than `refreshAfter` (15 minutes) refresh when
read. Options: `basePath`, `refreshAfter` and `maxAge` for caching, and `filters`, which lets
readers add [the filters](#filters), such as `?include=` and `?limit=`, to feed addresses (off by
default). If you cache feeds by address yourself, key them with `Server.filterQuery(url.searchParams)`:
the filters in a fixed order and nothing else, so `?x=1` can't skip your cache.

`Server.mcp(engine)` is a Fetch handler for MCP clients, the one behind everyrss.com/mcp: MCP's
Streamable HTTP transport without sessions, with the `find_feed` and `read_feed` tools. Mount it at a
path such as `/mcp`. `find_feed` returns URLs on the request's origin, or on `baseUrl`. Requests
from browsers need their `Origin` in `origins`. `beforeCall` and `beforeCreate` get each request,
so you can throw to limit tool calls and new sources.

```ts
const mcp = Server.mcp(engine)
app.all("/mcp", (c) => mcp(c.req.raw)) // Hono
```

Complete servers, each a few dozen lines:

- [`examples/custom-feed`](examples/custom-feed): three channels in one feed, with Hono.
- [`examples/node`](examples/node): every channel as its own feed, from plain Node.js with no
  framework.
- [`examples/deno`](examples/deno): the shortest, `Deno.serve(Server.handler(engine))` with
  `npm:everyrss`.
- [`examples/vercel`](examples/vercel): the handler on Vercel Functions, through one function and a
  rewrite.
- [`examples/nextjs`](examples/nextjs): the same feeds from a Next.js App Router route handler.

They keep feeds in `Store.memory()`; swap in a [persistent store](#stores) to keep them between
restarts.

### YouTube

Three providers, so you choose how to reach YouTube. All serve the same `/youtube/…` feeds.

|                           | `YouTube.rss()`                                               | `YouTube.dataAPI({ apiKey })`                                                                  | `YouTube.page()`                                           |
| ------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Needs                     | Nothing                                                       | A [YouTube Data API](https://console.cloud.google.com/apis/library/youtube.googleapis.com) key | Nothing                                                    |
| Finding a channel         | Reads its page, which YouTube sometimes puts behind a captcha | Asks the API                                                                                   | Reads its page, with no feed to fall back on               |
| Videos per list           | 15                                                            | 50                                                                                             | 15 to start, then each new one                             |
| Durations and live status | No                                                            | Yes                                                                                            | Yes                                                        |
| Deleted videos            | Stay in the feed                                              | Leave the feed                                                                                 | Stay in the feed                                           |
| Cost                      | Free                                                          | 1 quota unit to find a channel or playlist; per refresh, 1 per list or playlist plus 1 or 2    | Free; 1 request per list or playlist, plus 1 per new video |

All three fetch a channel's long-form videos, Shorts and livestreams. Pass `lists: ["videos"]` for
only long-form videos, in fewer requests.

Playlists work with all three too: `/youtube/{playlist ID}` serves a playlist's videos, named and
pictured by the playlist. YouTube's playlist feeds link Shorts as `/shorts/`, so `YouTube.rss()`
goes by each item's link, `YouTube.dataAPI()` treats videos of three minutes or less as Shorts,
and `YouTube.page()` goes by what YouTube says about each video. Only the Data API and the pages
know which items are livestreams or their recordings, so an RSS playlist shows a livestream as a
video.

#### YouTube's pages

`YouTube.page()` needs no key: it reads a channel's Videos, Shorts and Live tabs, or a playlist's
page. The tabs show lengths and live badges but no dates ("3 days ago"), so each video a feed
doesn't have yet is looked up once on the player endpoint YouTube's own pages use, for its
publication time to the second, its description and its live status: one request per new video, up
to 15 per refresh, from as far down each list as a public feed goes. A new feed starts with up to 15
of the newest videos and gains each new video from then on; older videos aren't added after the
fact. Videos a feed already has keep what another backend said about them, apart from a length they
didn't have and a stream that started or ended. Members-only videos are left out, as the feeds and
the Data API leave them out.

It isn't an official API, so YouTube can change it, and servers may get a cookie consent page or a
captcha instead; those fail upstream, so a fallback moves on. It works best as a fallback:

```ts
Backend.fallback([YouTube.rss(), YouTube.dataAPI({ apiKey }), YouTube.page()])
```

Items are the same whichever backend made them: key, link, title, description, author, kind and
date match to the second, so a feed that switches backends doesn't change or repeat its items. The
feeds have no durations, and the backends point at different thumbnail sizes or hosts. everyrss.com
falls back to the pages after the Data API, and right after the feeds where it has no key.

#### Hiding Shorts and livestreams

`YouTube.hideShorts()` drops Shorts; `{ unknown: "drop" }` also drops YouTube items it can't
classify. `YouTube.hideUpcoming()` drops premieres and streams that haven't started, until they
do. `YouTube.hideLiveStreams()` drops upcoming and live streams and their recordings;
`{ replays: "keep" }` keeps the recordings. Both need an item's live status: the Data API and
`YouTube.page()` say it, and with `YouTube.rss()`, so does [`YouTube.durations()`](#durations)
installed before them.
everyrss.com uses `hideShorts()` and `hideUpcoming()` on the `videos` list, which has no
livestreams, so its channel feeds are long-form videos only, with premieres once they start.

#### Durations

YouTube's public feeds don't say how long videos are, so `?min=` and `?max=` keep every video
from `YouTube.rss()`. `YouTube.durations({ apiKey })` fills them in from the Data API: one quota
unit per 50 new videos, with each duration saved. Videos that already have one, such as from
`YouTube.dataAPI()`, cost nothing, and a lookup that fails, such as when the key is out of quota,
leaves durations unknown until the next refresh. The same call marks premieres and streams that
haven't ended with `metadata.youtube.liveStatus` (`upcoming` or `live`) and their scheduled start,
for `hideUpcoming()` and calendars, and looks them up again each refresh until they have a
duration. everyrss.com uses it.

```ts
plugins: [YouTube.rss(), YouTube.durations({ apiKey }), YouTube.hideUpcoming(), Format.rss()]
```

#### Transcripts

`YouTube.transcripts()` appends each video's transcript to its content, so readers can skim or
search it. It needs no key: it reads the video's own captions first and falls back to
auto-generated ones, saves each transcript so a video is fetched once, and leaves videos without
captions as they were.

```ts
plugins: [YouTube.rss(), YouTube.transcripts(), Format.rss()]
```

It takes one or two requests per video, so everyrss.com doesn't enable it. Pass `{ freshFor }`, in
milliseconds, to read a saved transcript again after that long.

### Spotify

`Spotify.api({ clientId, clientSecret, market })` reads shows through the Spotify Web API, with an
app's client credentials. `market` is a two-letter country code for catalog availability, `US` by
default. Show and episode links both work. Unchanged shows cost nothing to refresh: Spotify answers
with `304 Not Modified` by ETag.

`Spotify.embed()` needs no key: it reads a show's public embed page, the player sites put on their
pages. That page has only the newest episode, without its description or language, and it isn't an
official API, so Spotify can change it. Its 30-second preview isn't added as an enclosure. It works
best as a fallback behind the API: the engine keeps episodes between refreshes, so feeds keep
growing while the API fails, and episodes a feed already has keep what the API said about them.

```ts
Backend.fallback([Spotify.api({ clientId, clientSecret }), Spotify.embed()])
```

On its own, a new feed starts with one episode and gains each new one from then on. everyrss.com
uses the fallback, and `Spotify.embed()` alone where it has no credentials.

### Apple Podcasts

`ApplePodcasts.api()` reads a show through Apple's public lookup API, then its own public RSS feed:
no key, and both show and episode links work. Episodes keep their audio enclosure, duration, the
feed's language and its chapters, inline (`psc:chapters`) or as a linked file (`podcast:chapters`),
so feeds from everyrss play in podcast apps. Shows Apple streams itself, without a
public feed, are not found.

`ApplePodcasts.page()` needs neither the lookup nor the show's feed: it reads a show's public pages
on podcasts.apple.com. The episodes page lists the 25 newest episodes, and each new episode's own
page gives its link and show notes, at most 10 a refresh. Episodes keep the feed's guid, link, show
notes, date, duration and audio, so they're the same items `ApplePodcasts.api()` makes, apart from
artwork Apple copies to its own servers, the audio's size, chapters and sometimes the title, which
Apple takes from `itunes:title`. Subscriber-only episodes are left out. It isn't an official
API, so Apple can change it. It works best as a fallback behind the API, for when Apple's lookup or
the show's own feed fails: episodes a feed already has, by guid or by audio file, keep what the
feed said about them, and the feed's version replaces any it added once it's back.

```ts
Backend.fallback([ApplePodcasts.api(), ApplePodcasts.page()])
```

everyrss.com uses the fallback.

### Twitch

`Twitch.api({ clientId, clientSecret, include })` reads channels through the Twitch Helix API, with
an app's client credentials. It lists a channel's past broadcasts; pass `include` with
`["highlights", "clips"]` to also fetch highlights and clips. Both `twitch.tv/{login}` and
`twitch.tv/{login}/videos` work.

`Twitch.gql({ include })` needs no key: it asks the GraphQL API twitch.tv's own pages use, with
their public client ID. It lists the same videos and clips as the Helix API (50 of each list, clips
by most viewed), as the same items, except that clip thumbnails come from another address. It isn't
an official API, so Twitch can change it or start asking for its integrity check, and then it fails
upstream. As a fallback behind the Helix API, clips a feed already has keep what the API said about
them.

```ts
Backend.fallback([Twitch.api({ clientId, clientSecret }), Twitch.gql()])
```

everyrss.com uses the fallback, and `Twitch.gql()` alone where it has no credentials.

### Formats

`Format.rss()`, `Format.json()`, `Format.atom()`, `Format.markdown()`, `Format.ical()` and
`Format.matter()` serve the files in [the table above](#feeds), and each takes `{ limit }` to cap
its items. The first format installed is the default, served when a feed address has no file name.

- RSS writes each item's duration as `itunes:duration` when a provider knows it, which podcast apps
  read. An item with an `enclosure` in its metadata gets an RSS `<enclosure>`, and an Atom
  `rel="enclosure"` link, so podcast feeds play. An enclosure is the `Enclosure` type:
  `{ url, type?, length? }`, with `length` in bytes as a number or a string of digits.
- Items with `chapters` in their metadata, `[{ start, title }]` with `start` in milliseconds, get
  [Podlove Simple Chapters](https://podlove.org/simple-chapters/) (`psc:chapters`) in RSS and Atom,
  which podcast apps show, and a list in `feed.md`. A chapters file a podcast links, in
  `podcastChapters` as `{ url, type? }`, becomes a `podcast:chapters` tag in RSS. JSON Feed has both
  under `_everyrss`, with the rest of an item's metadata.
- Thumbnails and artwork go everywhere a format has a place for them: an item's `image` as
  `media:thumbnail` and `itunes:image` (which podcast apps read) in RSS, `media:thumbnail` in Atom,
  `image` in JSON Feed, an image in `feed.md` and an [RFC 7986](https://www.rfc-editor.org/rfc/rfc7986#section-5.10)
  `IMAGE` in `calendar.ics`. The feed's own image is the RSS `<image>` and `itunes:image`, the Atom
  and JSON Feed `icon`, and the same in Markdown and iCalendar.
- `feed.md` is compact Markdown for LLMs and agents: each item becomes a heading with its date, link
  and duration, then its image and chapters, and descriptions are plain text.
- `calendar.ics` is a calendar to subscribe to: each item is an event that starts when it was
  published and lasts its duration, or an hour when that's unknown. YouTube premieres and upcoming
  livestreams start at their scheduled time, through the Data API.

Add your own with `Format.define({ file, contentType, render })`; `file` is the last part of its
address, such as `podcast.xml`, and `render` gets the feed and returns the body.

### Custom feeds

`Feed.define({ id, title, sources, steps, limit, description, link, image })` merges sources into one
feed, newest first. `sources` takes feed paths such as `youtube/3blue1brown` or any link a provider
supports. `steps` run on this feed only, after each source's own steps. Read it with
`engine.feed(id)` and render it like any other.

When the same episode is in several sources, add `Filter.duplicates()` to `steps`:

```ts
Feed.define({
  id: "podcast",
  title: "Podcast",
  sources: ["youtube/theshow", "spotify/4JH4tybY1zX6e5hjCwU6gF"],
  steps: [Filter.duplicates({ prefer: ["spotify"] })],
})
```

### Filtering items

Filters drop items. They run after every refresh, in the order plugins are installed, along with
[transforms](#transforming-items).

```ts
Filter.items((item) => item.duration === null || item.duration > 10 * 60_000)
Filter.duration({ min: "10m", max: "2h" })
Filter.language({ allow: ["en", "es"] })
Filter.duplicates({ prefer: ["youtube"] }) // the same item from several sources, kept once
```

`Filter.items()` keeps the items its callback returns true for, and takes the
[step options](#steps).

`Filter.duration({ min, max })` keeps items within those durations, inclusive, in seconds or as
strings such as `"90s"`, `"10m"` or `"1h30m"`. Items whose provider doesn't report a duration
are kept.

`Filter.language({ allow })` keeps only items in those languages. Items carry a language when the
provider says it, such as Spotify episodes, Apple Podcasts feeds and YouTube videos from the Data
API; otherwise everyrss detects it from the title and description, from their writing system and
common words. The detector only knows a handful of languages, so items whose language it can't tell
are kept.

`Filter.duplicates({ window, prefer })` drops items that look like the same one from another
source: the same link or enclosure (`metadata.enclosure`), or the same title (ignoring case,
accents, punctuation and suffixes such as `| Podcast`) published within `window` (3 days by
default). It keeps the earliest published copy, unless `prefer` lists provider ids, most preferred
first. It runs on the whole feed, so use it in a custom feed's `steps`.

### Transforming items

Transforms change items. Return `null` from `Transform.items()` to drop an item.

```ts
Transform.items((item) => ({ ...item, title: item.title.trim() }))
Transform.feed((items) => items.slice(0, 20)) // the whole feed at once
Transform.chapters() // "0:00 Intro" lines in descriptions become chapters
Transform.pace({ max: 5, per: "1d" }) // a sudden flood of new items appears 5 a day
```

`Transform.items()` takes the [step options](#steps). `Transform.feed()` runs after the item
steps, on each source's feed, or on a custom feed's merged items when it's in that feed's `steps`.
Its callback gets the items, their sources and the engine's HTTP client and clock, the way
providers do: `(items, sources, { get, now })`.

`Transform.chapters()` reads chapters from descriptions the way YouTube does: lines that start with
a timestamp (`0:00 Intro`, `12:34 Topic`, `1:02:03 Outro`), the first at 0:00, at least three,
each later than the last. They go in `item.metadata.chapters` as `[{ start, title }]`, with
`start` in milliseconds, unless the item already has chapters, and the formats render them.
everyrss.com uses it. `Chapter` is their type.

`Transform.pace({ max, per })` drips a sudden flood of new items into a feed instead of showing
them all at once, such as the podcast that uploaded its 87-episode back catalog to Spotify again,
with new IDs and new dates. Once more than `max` (5) new items arrive within `per` (`"1d"`, in
seconds or a string such as `"12h"`), the rest wait and appear at that rate, newest first, with
their own dates. While the flood lasts, newer items go first; once it's over, new items show right
away. A source's first fetch, and the items a feed had when the step was added, are never held
back, and a source that usually publishes more gets twice its busiest `per`. It keeps what it saw
in the store, for each source; in a custom feed's `steps` it paces each source on its own. Items
wait as long as the source keeps them, up to its provider's `retain`. everyrss.com uses it.

### Steps

Filters and transforms are steps. A version saves each item's result, so expensive checks run once
per item. `freshFor` recomputes it after that many milliseconds, and `appliesTo` limits a step to
some sources. `Filter.items()` and `Transform.items()` take them, with an `id`:

```ts
Filter.items(async (item) => isAboutProgramming(item.title), {
  id: "programming",
  version: "1",
  freshFor: 7 * 86_400_000,
  appliesTo: (source) => source.provider === "youtube",
})
```

`Step.define(step)` wraps a step of your own into a plugin: an `id` and
`apply(item, source, context)`, with the same options. A versioned step can also take
`save(result, item)`, returning false for results that should apply now but run again on the next
refresh, such as a video's before it premieres. [A step](#a-step) writes one.

### AI

`everyrss/ai` has steps that ask an AI model about each item, on the
[AI SDK](https://ai-sdk.dev). Install `ai` and a provider package next to everyrss:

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

`model` is any AI SDK language model, or a model ID string such as `"openai/gpt-6-astra"` that the
AI SDK resolves through AI Gateway. A [decision model](https://ai-sdk.dev/docs/ai-sdk-core/decisions)
answers each item with a probability instead of yes or no, and the filter keeps items at or above
`threshold` (0.5 by default). Language models only say yes or no, so `threshold` doesn't apply to
them.

```ts
AI.filter({
  model: openai.decisionModel("gpt-6-luna"),
  keep: "talks about Rust or Go",
  threshold: 0.8,
})
```

`AI.transform()` rewrites an item's `title` or `description` with a prompt, such as to summarise
or translate it. It needs a language model, and throws `InvalidInput` for a decision model.

```ts
AI.transform({
  model: openai("gpt-6-astra"),
  field: "description",
  prompt: "Summarise in two sentences",
})
AI.transform({ model: openai("gpt-6-astra"), field: "title", prompt: "Translate to Spanish" })
```

Both send about 20 items per call (`batch` changes it), with each item's title, author,
description, duration, kind and, after `YouTube.transcripts()`, transcript, trimmed to a few
thousand characters. Answers are saved per item, so each item is asked about once; changing the
model, `keep`, `threshold`, `field` or `prompt` asks again. Steps run in order, so put them
after the steps whose output they should read.

When the model gives no answer for an item, such as when a call fails or the model refuses,
`AI.filter()` holds the item back and asks about it again on the next refresh: feed readers keep
items they've already shown, so showing an item and filtering it out later wouldn't work.
`AI.transform()` leaves such an item as it was until then. Failures never fail a refresh; pass
`onError` to log them. `appliesTo` limits either step to some sources. They're plugins, so they
work with [`everyrss/effect`](#effect) too.

### Fallbacks and splits

`Backend.fallback()` and `Backend.split()` combine backends for the same provider into one,
and nest inside each other:

```ts
Backend.fallback([
  YouTube.rss(),
  Backend.split([YouTube.dataAPI({ apiKey: keyA }), YouTube.dataAPI({ apiKey: keyB })]),
])
```

`fallback` tries backends in order. `split` starts each request with the next backend. Both
move on when a backend is down, rate limited or failing upstream, and stop when a channel doesn't
exist or the input is wrong. A rate-limited backend is skipped until it asked to come back, and
when every backend is, the chain fails with `RateLimited` until the first is back. Options:
`retryCount` (0–3, retries the whole chain), `retryDelay` (ms, doubling), `timeout` per attempt (8s)
and `budget` for the whole chain (20s). everyrss.com uses `Backend.fallback([YouTube.rss(),
YouTube.dataAPI(...), YouTube.page()])`, `Backend.fallback([Spotify.api(...), Spotify.embed()])`,
`Backend.fallback([ApplePodcasts.api(), ApplePodcasts.page()])` and
`Backend.fallback([Twitch.api(...), Twitch.gql()])`.

### Stores

The store keeps sources, their items and saved step results between restarts:

| Store                      | Where it keeps them                                                   |
| -------------------------- | --------------------------------------------------------------------- |
| `Store.memory()`           | In memory, for scripts, tests and demos                               |
| `Store.sqlite(db)`         | A SQLite file through `bun:sqlite`, `better-sqlite3` or `node:sqlite` |
| `Store.d1(db)`             | Cloudflare D1, or anything with D1's interface                        |
| `Store.durableObject(sql)` | A Durable Object's SQLite storage                                     |
| `Store.kv(namespace)`      | Workers KV, or anything shaped like it                                |
| `Store.postgres(query)`    | Postgres, through the driver you already use                          |
| `Store.define(...)`        | Anything else, through six async functions                            |

#### SQLite

`Store.sqlite(db)` is for self-hosting: pass a `bun:sqlite`, `better-sqlite3` or `node:sqlite`
database, and it creates its tables if they're missing.

```ts
import { Database } from "bun:sqlite"
import { Engine, Format, Store, YouTube } from "everyrss"

const engine = Engine.create({
  store: Store.sqlite(new Database("everyrss.db")),
  plugins: [YouTube.rss(), Format.rss()],
})
```

`Store.d1(db)` is the same store through D1's interface: pass Cloudflare D1 directly, or anything
with `prepare`, `bind`, `all`, `run` and `batch`. Create its tables with `Store.schema`, in a
migration.

`Store.d1(db, { columns, available })` and `Store.sqlite(db, { columns, available })` save extra
columns of your own and hide rows, which is how everyrss.com keeps refresh schedules and takedowns
in the same table.

#### Durable Objects

`Store.durableObject(sql)` keeps them in a Durable Object's SQLite storage instead, for one object
per feed or per instance. Pass `ctx.storage.sql` as it is:

```ts
import { DurableObject } from "cloudflare:workers"
import { Store } from "everyrss"

export class Feed extends DurableObject<Env> {
  readonly store = Store.durableObject(this.ctx.storage.sql)

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec(Store.schema) // creates its tables if they're missing
  }
}
```

Only SQLite-backed Durable Objects have `ctx.storage.sql`, so list the class under
`new_sqlite_classes` in its migration in your Wrangler config, not `new_classes`.

#### KV

`Store.kv(namespace)` keeps the same data in a key-value namespace shaped like Cloudflare KV's: pass
a Workers KV binding, or anything with `get`, `put`, `delete` and `list`. Its keys start with
`source/`, `alias/` or `result/`, so a namespace can hold other keys too. KV is eventually
consistent, so a source can be added again after its alias appears, and a versioned step can run
once more.

#### Postgres

`Store.postgres(query)` keeps the same tables in Postgres, through a function that runs one
parameterized query and returns its rows, so the package doesn't depend on a driver:

```ts
import postgres from "postgres"

const sql = postgres(process.env.DATABASE_URL!)
const store = Store.postgres((text, values) => sql.unsafe(text, values))
```

| Driver                                                                 | The function to pass                                             |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [postgres.js](https://github.com/porsager/postgres)                    | `(text, values) => sql.unsafe(text, values)`                     |
| [pg](https://node-postgres.com)                                        | `(text, values) => pool.query(text, values).then((r) => r.rows)` |
| [Neon serverless](https://neon.tech/docs/serverless/serverless-driver) | `(text, values) => sql.query(text, values)`                      |

Create the tables with `Store.postgresSchema`, copied into your migrations or sent as one query
without parameters (`await sql.unsafe(Store.postgresSchema)` with postgres.js,
`await pool.query(Store.postgresSchema)` with pg); drivers that send one statement per query, such
as Neon's HTTP one, need it split. Pass `{ columns, available }` like the SQLite stores' options.

#### Your own store

For anything else, `Store.define()` takes six async functions: `getAlias`, `putAlias`,
`getSource`, `putSource`, `getResults` and `putResults`.

### Your own sources

`Provider.define()` adds a source, written as async functions:

```ts
import { Provider } from "everyrss"

Provider.define({
  id: "articles", // the first part of its feed addresses: /articles/{ref}
  matches: (url) => url.hostname === "example.com",
  ref: (url) => url.pathname.slice(1) || undefined,
  url: (ref) => new URL(`https://example.com/${ref}`),
  resolve: async (url, { get }) => ({ key, url: url.href, name, image: null }),
  fetch: async (source, { get }) => ({ items }),
})
```

Throw an everyrss error, such as `new NotFound({ message })` or `new RateLimited({ message,
retryAfter })`, to choose what readers and `Backend.fallback()` see; anything else becomes an
`UpstreamError`. `get(url, headers)` uses the engine's HTTP client, which `Engine.create({ fetch })`
can replace in tests.

`fetch` gets the items the last refresh kept and its validators, such as ETags, for conditional
requests. Return `notModified: true` when upstream says nothing changed, `removed` for items upstream
confirmed are gone, and `validators` to keep for next time. `Plugin.define({ id, providers, steps,
feedSteps, formats, feeds })` bundles several of these into one plugin.

#### Testing a provider

`everyrss/testing` answers a provider's HTTP from routes, so tests run without the network:

```ts
import { Format } from "everyrss"
import { reply, testEngine } from "everyrss/testing"

const engine = testEngine({
  plugins: [myProvider, Format.rss()], // the plugin from above
  routes: [
    [/example\.com\/news$/, reply("<html>…</html>")],
    [/example\.com\/missing$/, reply("", 404)],
  ],
})

const source = await engine.open("articles", "news")
const { body } = await engine.render(source, "rss.xml", "https://example.com/articles/news.xml")
expect(engine.requests).toEqual(["GET https://example.com/news"])
```

A route is a URL prefix or RegExp and what it answers, or a function that returns a reply or
`undefined` to try the next one; requests that no route answers get a 404. `testEngine()` returns the
Promise engine with `requests`, `store`, `http` and `fetch` added. `fakeHttp(routes)` takes the
same routes and returns `{ http, fetch, requests }`, for an Effect engine's `http` or a Promise
engine's `fetch`.

### Writing a plugin

A plugin is an object with an `id` and any of `providers`, `steps`, `feedSteps`, `formats` and
`feeds`. This one turns a blog's JSON API into feeds, adds each post's full text and serves a
plain-text format, then tests it without the network.

#### A provider

A provider is where items come from. Its `id` is the first segment of its feed paths, so this one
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

Items need every field of `Item`: `key` is unique within the provider, `duration` is milliseconds
or `null`, and `metadata` is free-form JSON, such as `enclosure` for audio or `chapters`. The
engine keeps items `fetch` no longer returns, up to `retain`, so feeds outlive short upstream
windows. `get` goes through the engine's HTTP client, so tests can answer it. Throw an
[everyrss error](#your-own-sources) to choose the status readers see.

#### A step

Steps run on each item after every refresh, in the order plugins are installed; return `null` to
drop an item. A step without a `version` runs on every item on every refresh, so keep those cheap.
Set a `version` for expensive work, such as a request or an AI call per item: each item's result is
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

#### A format

A format renders a feed as a file. `render` gets the feed, with its title, link, image, items,
sources and `now`, after the reader's [filters](#filters), and returns the body.

```ts
import { Format } from "everyrss"

const titles: Format.Format = {
  file: "titles.txt", // served at /blog/ada/titles.txt
  contentType: "text/plain; charset=utf-8",
  render: (feed) => feed.items.map((item) => `${item.title} ${item.url}`).join("\n"),
}
```

#### The plugin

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

#### Testing it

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
[Testing a provider](#testing-a-provider).

### Effect

Everything above uses Promises, so you don't need Effect to use everyrss. The engine is written with
[Effect](https://effect.website), and `everyrss/effect` has the same namespaces for Effect programs:

```ts
import { Engine, Filter, Server, Store, Transform, YouTube } from "everyrss/effect"
```

- `Engine.create()` returns an engine whose methods return Effects with typed errors.
- `Server.handler()` and `Server.mcp()` take a `Request` and return an Effect of the `Response`.
- `Filter.items()`, `Transform.items()`, `Transform.feed()`, `Step`, `Provider` and `Plugin` take
  Effect callbacks; `Store` is the Effect store interface.
- `Http.fetch()` builds the HTTP client an Effect engine can take.

`YouTube`, `Spotify`, `ApplePodcasts`, `Twitch`, `Format`, `Feed` and `Backend` are the same in both,
and so are the other filters and transforms. Plugins, formats and stores work with either engine.

## everyrss.com's code

[`packages/web`](packages/web) is everyrss.com: a Cloudflare Worker with D1 built on the package.
On top of it, it adds what a public instance needs: the landing page, per-IP limits, a cap on
sources, an hourly cron refresh, an edge cache, takedowns and removing feeds nobody reads. It also
serves a `/status` page, with `/status.json` beside it, counting sources by provider,
how many refreshed in the last hour and day, and the feeds that are stale or failing, and
[`/llms.txt`](https://everyrss.com/llms.txt) and `/llms-full.txt` for LLMs. It's a fuller
example than `examples/custom-feed`, not something you need to run.

```sh
cp packages/web/.dev.vars.example packages/web/.dev.vars   # optional credentials
bun run dev                                                 # http://localhost:8787
```

## Development

```sh
bun run check    # Oxlint, TypeScript and Effect diagnostics
bun run format
bun run test
bun run cli https://www.youtube.com/@3blue1brown
bun --cwd examples/custom-feed start
bun --cwd examples/node start
bun run --cwd examples/nextjs dev
(cd examples/deno && deno task start)
```

The SDK docs are at `/docs` (and `/docs.md`), served from `packages/web/src/docs.md`. Keep
them in step with this README.

Releases: bump the version in `packages/core/package.json`, add it to `packages/web/src/changelog.md`
(served at `/changelog`, `/changelog.xml` and `/changelog.json`) and push to `main`. GitHub Actions publishes it
to npm with trusted publishing.

## License

MIT
