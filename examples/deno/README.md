# Deno

A YouTube feed with nothing but [Deno](https://deno.com) and the published package.

```sh
deno task start   # http://localhost:8000/youtube/@3blue1brown
```

`Deno.serve()` takes `Server.handler(engine)` as it is: any Fetch handler works, so there's no
adapter. `deno.json` points `everyrss` at npm, so the package installs on first run, and
`deno task dev` restarts on changes.

Feeds refresh when they're read and more than 15 minutes old. `Store.memory()` forgets them on
restart; `Store.d1()` keeps them, given a database with D1's interface: Cloudflare D1 itself, or a
small adapter around `node:sqlite`.
