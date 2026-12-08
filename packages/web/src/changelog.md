# everyrss changelog

what's new in the [everyrss](https://www.npmjs.com/package/everyrss) package and on everyrss.com.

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
