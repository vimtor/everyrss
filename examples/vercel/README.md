# Vercel

everyrss feeds on [Vercel Functions](https://vercel.com/docs/functions), without a framework.

```sh
bun install
npx vercel dev   # http://localhost:3000/youtube/@3blue1brown
```

`api/index.ts` exports the handler from `Server.handler()` as a Fetch handler, and
`vercel.json` rewrites every path to it, so feeds live at the root:
`/youtube/@3blue1brown`, `/youtube/@3blue1brown/feed.json`, `/?url={link}`.

To request a feed without the Vercel CLI:

```sh
bun run feed /youtube/@3blue1brown/feed.json
```

## Memory resets

`Store.memory()` lives inside each function instance. When Vercel starts a fresh instance, or
scales up, its feeds are fetched again; an instance that stays warm keeps them. That's fine for a
demo, and it costs one upstream request per instance per refresh.

For feeds that persist, swap it for a store backed by a database: functions have no disk to keep
a SQLite file on. `Store.postgres()` takes any Postgres driver, such as Neon's serverless one:

```ts
import { neon } from "@neondatabase/serverless"

const sql = neon(process.env.DATABASE_URL!)
const store = Store.postgres((text, values) => sql.query(text, values))
```

Create its tables once with `Store.postgresSchema`, split into one statement per query for Neon's
HTTP driver. `Store.define()` adapts Redis or any other KV through its six async functions.
