# Node

A plain Node.js server for everyrss feeds, with `node:http` and no framework.

```sh
bun install
bun start   # http://localhost:3000/youtube/@3blue1brown
```

`index.js` turns each `IncomingMessage` into a `Request`, passes it to `Server.handler()` and
writes the `Response` back. It serves every channel on its own, as RSS or `feed.json`, and
refreshes feeds when they're read and more than 15 minutes old.

Feeds stay in memory, so the first read after a restart refreshes them. To keep them, swap
`Store.memory()` for `Store.sqlite(new DatabaseSync("everyrss.db"))` with `node:sqlite`, or for
`Store.postgres()` with your Postgres driver. Set `PORT` to listen somewhere else.

Run it from this repo with Node.js 22.6 or newer: everyrss ships TypeScript, and Node only strips
it outside `node_modules`.
