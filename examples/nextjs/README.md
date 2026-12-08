# Next.js

Every YouTube channel, and every Spotify show once it has credentials, as a feed served by a
[Next.js](https://nextjs.org) App Router route handler.

```sh
bun install
bun dev     # http://localhost:3000/youtube/@3blue1brown
```

`lib/engine.ts` builds an everyrss engine with `Store.memory()` and `YouTube.rss()`, then wraps it
in `Server.handler()`. `app/[...path]/route.ts` hands every request to that handler, so feeds keep
their addresses: `/youtube/{@handle}` and `/youtube/{@handle}/feed.json`. `app/page.tsx` owns the
root path, where it lists a couple of feeds and forwards `/?url={link}` to the feed of that link.

Set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`, in the environment or in `.env.local`, before
starting to serve `/spotify/{show ID}` too. Feeds refresh when they're read and more than 15
minutes old.

`bun run build` and `bun start` run the production server. Swap `Store.memory()` for `Store.sqlite()`
or `Store.postgres()` to keep feeds between restarts.
