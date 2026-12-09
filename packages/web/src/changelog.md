# everyrss changelog

what's new in the [everyrss](https://www.npmjs.com/package/everyrss) package and on everyrss.com.

## 0.14.1 · 2026-12-09 11:08 utc

- `Transform.pace()` no longer switches itself off for a new show whose first episodes came out together.
- everyrss.com keeps a quiet show's pacing while its feed exists, and a feed added again starts over like a new one.
- a custom feed's versioned steps save their results under the feed, so two feeds don't share them.
- a backend inside a fallback is only paused for its own rate limit, so a key that recovered gets used again.
- when every backend is rate limited, the answer is `RateLimited` with when to retry, a 429 on everyrss.com.

## 0.14.0 · 2026-12-09 09:40 utc

- `Transform.pace({ max, per })` drips a sudden flood of new items into a feed instead of showing them all at once, such as a show uploading its back catalog again. new episodes skip the queue, nothing is hidden for good, and a show's usual pace is never held back. everyrss.com uses it, 5 a day at most.
- steps can keep state for each source between refreshes.
- `Backend.loadBalancer()` is now `Backend.split()`.

## 0.13.0 · 2026-12-08 19:42 utc

- `YouTube.page()` reads a channel's own tabs with no key, dating new videos through youtube's player endpoint. everyrss.com tries it after the public feeds and the data api.
- `ApplePodcasts.page()` reads up to 25 episodes from apple's show pages with no key, for when the lookup or a show's own feed fails. everyrss.com falls back to it.
- `Twitch.gql()` reads past broadcasts, highlights and clips through twitch.tv's own graphql api, with no credentials. everyrss.com falls back to it, and twitch feeds now work without credentials.
- an apple podcast whose feed changes an episode's guid keeps one item for it, matched by its audio file.
- one podcast host failing no longer pauses apple podcasts for every show.
- youtube's feeds vanishing for a channel that exists now fails upstream, so fallbacks move on.

## 0.12.0 · 2026-12-08 18:44 utc

- `Step` splits into `Filter` and `Transform`. the old names are gone:
  - `Filter.items()` was `Step.filter()`, `Filter.duration()` was `Step.duration()`, `Filter.language()` was `Step.language()` and `Filter.duplicates()` was `Step.dedupe()`.
  - `Transform.items()` was `Step.transform()`, `Transform.feed()` was `Step.transformFeed()` and `Transform.chapters()` was `Step.chapters()`.
  - `Transform.feed()`'s callback also gets the plugin context, so it replaces `Step.defineFeed()`.
  - `Step.define()` stays, for steps of your own.
- errors name the function that failed, such as `Filter.items() failed`.

## 0.11.0 · 2026-12-08 17:12 utc

- `Spotify.embed()` reads a show's newest episode from spotify's public embed page, with no key. everyrss.com falls back to it when the web api fails, and anyone without spotify credentials can use it on its own.
- when spotify refuses the client credentials, `Spotify.api()` fails as an upstream error, so fallbacks move on.
- `Server.filterQuery()` writes a query string's filters in a fixed order and nothing else, for cache keys. everyrss.com uses it, so extra parameters can't skip its cache.

## 0.10.0 · 2026-12-08 15:40 utc

- `everyrss/ai`: `AI.filter()` keeps the items that match a description in plain words, and `AI.transform()` rewrites titles or descriptions, such as to summarise or translate them. both take an [ai sdk](https://ai-sdk.dev) model, which you install next to everyrss.
- `AI.filter()` also takes decision models, such as `openai.decisionModel("gpt-6-luna")`, with a `threshold` on their probability.
- answers are saved, so each item is asked once. items the model hasn't answered yet stay out of the feed and are asked again on the next refresh.
- a versioned step's `save()` also gets the item it ran on.

## 0.9.0 · 2026-12-08 13:33 utc

- `?since=7d` keeps the items from the last 7 days, and `?order=oldest` puts the oldest first.
- chapters: `Step.chapters()` turns "0:00 intro" lines in descriptions and show notes into chapters that podcast apps show. apple podcasts' own chapters come through too.
- `YouTube.hideUpcoming()` hides premieres until they start. `YouTube.durations()` now also records whether a video is upcoming or live.
- thumbnails in every format: `itunes:image` in rss, and images in markdown and icalendar.
- steps can leave a result unsaved with `save`, so it runs again on the next refresh.
- a guide to writing a plugin in /docs.
- everyrss.com has /changelog, /llms.txt and /llms-full.txt, and search engines can index it.

## 0.8.0 · 2026-12-08 10:47 utc

- an mcp server at everyrss.com/mcp, with `find_feed` and `read_feed`. `Server.mcp(engine)` serves your own.
- the cli is a small client of everyrss.com: `npx everyrss youtube.com/@mkbhd`. point it at your own server with `--server` or `EVERYRSS_URL`.
- `?min=` and `?max=` keep items by length, such as `?min=10m`.
- `YouTube.durations({ apiKey })` fills in video lengths, one api call per 50 new videos.
- steps can handle a batch of items at once with `applyAll`.
- atom's `<updated>` only changes when there's a new item.

## 0.7.0 · 2026-12-08 09:50 utc

- youtube paths drop the `@`, as in everyrss.com/youtube/mkbhd. paths with the `@` keep working.

## 0.6.0 · 2026-12-08 09:09 utc

- apple podcasts, twitch channels and youtube playlists.
- atom, markdown (`feed.md`) and icalendar (`calendar.ics`) formats.
- filters in the url: `?include=`, `?exclude=` and `?limit=`, with `Server.handler(engine, { filters: true })`.
- `Step.duration()`, `Step.language()`, `Step.dedupe()` and opt-in youtube transcripts.
- stores for sqlite, postgres, cloudflare kv and durable objects.
- `everyrss/testing`, with fake http and a memory store for plugin authors.
- examples for node, deno, next.js and vercel.

## 0.5.1 · 2026-12-06 19:21 utc

- only feeds that are actually new count towards the new feed limit, not typos or new names for known channels.

## 0.5.0 · 2026-12-06 15:16 utc

- one namespace per concept, such as `Engine`, `YouTube` and `Format`, from two entry points: `everyrss` for promises and `everyrss/effect` for effect.

## 0.4.0 · 2026-12-06 14:55 utc

- promises at the package root. the effect api moves to `everyrss/effect`.

## 0.3.0 · 2026-12-06 13:23 utc

- a promise api, a fetch handler for any server and a first example.

## 0.2.0 · 2026-12-06 13:02 utc

- youtube from its public feeds or the data api, with shorts and live streams hidden on request.
- spotify shows, revalidated with etags so unchanged shows cost nothing.
- fallbacks and load balancing between backends, with retries, timeouts and rate limit cooldowns.
- custom feeds made of several sources.
- memory and d1 stores.

## 0.1.1 · 2026-12-06 11:39 utc

- the cli takes links without `https://`.

## 0.1.0 · 2026-12-04 18:21 utc

- the first release: a small plugin engine with youtube and spotify, rss, json feed and matter formats, and a cli.
