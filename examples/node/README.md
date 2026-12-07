# Node

A plain Node.js server for everyrss feeds, with `node:http` and no framework.

```sh
bun install
bun start   # http://localhost:3000/youtube/@3blue1brown
```

`index.js` turns each `IncomingMessage` into a `Request`, passes it to `Server.handler()` and
writes the `Response` back. It serves every channel on its own, as RSS or `feed.json`, and
refreshes feeds when they're read and more than 15 minutes old.

Feeds stay in memory, or in `feeds.db` when the installed everyrss has `Store.sqlite()`. Set
`PORT` to listen somewhere else.
