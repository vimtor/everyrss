# myfeed

An embeddable, self-hostable feed server. Add URLs; plugins turn their content
into feeds. TypeScript, Effect 4, Bun, Cloudflare Workers and D1.

- Content-neutral items for videos, articles, newsletters, and other content.
- YouTube RSS and Data API backends, Shorts filtering, and dynamic aggregates.
- Composable `fallback()`, `transform()`, and `filter()` plugins.
- RSS is a plugin. Sources, transformations, feed providers, and renderers are extensible.
- Provider-driven, cached-on-demand retrieval with persistent transformation results.
- HTTP Basic management authentication and revocable, feed-scoped read tokens.
- Effect Schema → HTTP API, OpenAPI, typed client, and Incur CLI commands.
- Memory and D1 storage implementations.

## Run locally

Requires Bun 1.4 or later.

```sh
bun install
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
bun run dev
```

Wrangler applies local migrations and starts at <http://localhost:8787>. D1 state
persists in `packages/worker/.wrangler/state/`. These commands use local resources.

In another terminal:

```sh
export MYFEED_PASSWORD=development-only-change-me

bun run cli api createUrl \
  --url https://www.youtube.com/channel/UCHnyfMqiRRG1u-2MsSQLbXA

bun run cli api createUrl \
  --url https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw

bun run cli api createReadToken --feedId youtube --json
```

Subscribe using the returned token:

```text
http://localhost:8787/f/youtube/rss.xml?token=TOKEN&limit=10
```

The example provides one private feed per URL and a `youtube` aggregate.
`hideShorts()` applies to YouTube items. URL responses include generated feed
paths. Set `YOUTUBE_API_KEY` in `.dev.vars` to enable the official API as fallback.

For a direct request using the management credential:

```sh
curl -u "admin:$MYFEED_PASSWORD" \
  'http://localhost:8787/f/youtube/rss.xml?limit=10'
```

## API

| Method | Path                          | Purpose                                           |
| ------ | ----------------------------- | ------------------------------------------------- |
| POST   | `/api/urls`                   | Register a URL and return generated feeds.        |
| GET    | `/api/urls?limit=50&after=ID` | List URLs and feeds; response includes `next`.    |
| GET    | `/api/urls/{id}`              | URL details and generated feed links.             |
| DELETE | `/api/urls/{id}`              | Delete the URL and retained items.                |
| POST   | `/api/tokens`                 | Issue a read token for `{ "feedId": "youtube" }`. |
| DELETE | `/api/tokens/{id}`            | Revoke a read token.                              |
| GET    | `/f/{id}/{format}`            | Render a plugin-defined feed.                     |
| GET    | `/f/{id}`                     | Redirect to the first installed renderer.         |
| GET    | `/openapi.json`               | Generated contract for this installation.         |
| GET    | `/health`                     | Health response.                                  |

Management requests require HTTP Basic authentication. Feed access uses Basic
authentication or `?token=…`; providers can explicitly publish public feeds.
Tokens grant access to exactly one feed, and only their SHA-256 digests are
stored. Rotate a token by issuing a replacement and revoking the old token ID.

Registration accepts only a URL:

```json
{
  "url": "https://www.youtube.com/@veritasium"
}
```

Canonical channel URLs, handles, legacy `/c/` and `/user/` URLs, and YouTube feed
URLs are supported. Handle and legacy lookup uses public channel metadata. A
canonical `/channel/UC…` URL avoids that lookup. Equivalent URLs resolve to one
record per configured storage instance, including concurrent registrations. POST returns `200`
with `{ id, url, feeds }` for both new and existing records. Unsupported URLs
fail with `400`; backend outages have separate typed errors. Feed titles come
from upstream metadata. URL records have no PATCH operation or custom names.

Feed `limit` defaults to 50 and accepts 1–100. Filtering and sorting happen before
the limit. Responses include deterministic ETags and support `If-None-Match`.

## CLI

```sh
export MYFEED_URL=http://localhost:8787
export MYFEED_USERNAME=admin
export MYFEED_PASSWORD=development-only-change-me

bun run cli api --help
bun run cli api createUrl --schema --json
bun run cli api listUrls --json
bun run cli --llms
```

The request gateway also accepts JSON bodies:

```sh
bun run cli request api/urls -X POST -d '{"url":"https://www.youtube.com/@veritasium"}'
```

Incur reads the server's OpenAPI document to discover commands and schemas.
The same CLI can target another deployment through `MYFEED_URL`.

## Embed

```ts
import { createMyFeed } from "myfeed"
import { httpBasic } from "@myfeed/auth/http-basic"
import { memory } from "@myfeed/storage/memory"
import { rss } from "@myfeed/plugin/rss"
import { youtubeRSS, hideShorts } from "@myfeed/plugin/youtube"

const feed = createMyFeed({
  storage: memory(),
  auth: httpBasic({ username: "admin", password: "example-password" }),
  plugins: [youtubeRSS(), hideShorts(), rss()],
})

// Bun
const server = Bun.serve({ fetch: feed.handler })

// Hono: app.all("*", (c) => feed.handler(c.req.raw))

// On application shutdown:
server.stop()
await feed.dispose()
```

`feed.api` exposes in-process operations. They accept an explicit `Principal`
and apply the same policy as HTTP requests. `feed.layer` and `myfeed/effect`
expose the Effect services for native Effect applications.

The core owns one shared source catalog. An embedding/hosted application manages
its own registrations and passes authorized `sourceIds` to `feed.api.render()`.
Different selections share upstream retrieval and have independently keyed feed
snapshots. See [the hosting boundary](packages/core/README.md#hosting-boundary).

`sourceFeeds()` is included by default and generates one private feed per URL.
Include it explicitly to configure visibility.

## Compose retrieval and transformations

```ts
import { fallback, transform, filter } from "myfeed"
import { youtubeRSS, youtubeAPI, hideShorts } from "@myfeed/plugin/youtube"
import { rss } from "@myfeed/plugin/rss"

const plugins = [
  fallback([youtubeRSS(), youtubeAPI({ apiKey: "your-key" })]),
  hideShorts(),
  transform((item) => ({ ...item, title: item.title.trim() })),
  filter((item) => !item.title.includes("Sponsored")),
  rss(),
]
```

Fallback tries compatible backends in order for both URL resolution and content
retrieval. Rate-limit cooldowns persist across requests. Both YouTube backends
share canonical channel/video identities; validators remain backend-specific.
The Data API doesn't classify Shorts, so its items are `unknown`; configure
`hideShorts({ unknown: "drop" })` to remove those too.

Generic callbacks accept values or Promises. They run each render; supply an
explicit `{ id, revision }` as the second argument for persistent memoization.
See [plugin development](packages/plugin/README.md) for callback context,
freshness, retry behavior, and custom retrieval backends.

The Cloudflare example uses `toCloudflare(config)`. Its adapter owns one runtime
per invocation; D1 shares persistence and cache leases. `config.ts` is ordinary
application code imported by `src/index.ts`.

See [plugin development](packages/plugin/README.md),
[engine and storage architecture](packages/core/README.md), and
[the Cloudflare example](packages/worker/README.md).

## Repository

```text
packages/
  core/       Schemas, services, plugin contracts, cache and feed engine
  api/        Effect HTTP contract, handlers, generated typed client
  myfeed/     Public createMyFeed facade
  plugin/     YouTube, hideShorts, sourceFeeds, aggregator, RSS
  storage/    Memory and D1 adapters, SQL migrations
  auth/       HTTP Basic adapter
  adapter/    Cloudflare runtime adapter
  worker/     Local Wrangler application
  cli/        Incur CLI
  tooling/    Vendored anti-slop rules
```

Workspace packages export TypeScript source for Bun, Wrangler, and TS-aware
bundlers. Dependencies and Effect's beta release are pinned in `bun.lock`.

Source and item common fields are SQL columns. Both use `upstream_key` for
provider identity; items additionally have an auto-generated integer `id`.
`image` and provider-specific `metadata` are JSON objects. The schema starts from
`packages/storage/migrations/0001_schema.sql`. For a local schema reset, stop
Wrangler and move aside `packages/worker/.wrangler/state` before restarting.

## Development

```sh
bun run check           # Oxlint defaults + anti-slop + Effect diagnostics + TypeScript
bun run format          # Format in place
bun run test            # Bun unit/in-process integration tests
bun run test:migration  # SQLite schema, constraints, and lease checks
bun run types           # Regenerate Wrangler environment types
bun run db:migrate      # Apply local D1 migrations
```

The Effect-tsgo integration is installed by `prepare`. Upgrade TypeScript,
Oxlint, `oxlint-tsgolint`, and `@effect/tsgo` together according to their supported
version matrix. Anti-slop sources and license are vendored under
`packages/tooling/anti-slop/` with an upstream revision.

## License

MIT.
