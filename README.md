# FeedBrew

Your sources. Your recipe. <https://feedbrew.sh>

An embeddable feed engine and self-hostable server. Add URLs; plugins turn their
content into feeds. TypeScript, Effect 4, Bun, Cloudflare Workers and D1.

- Content-neutral items for videos, articles, newsletters, and other content.
- YouTube RSS and Data API backends, Shorts filtering, and dynamic aggregates.
- Spotify podcast API retrieval and artwork, with RSS, Matter, and JSON output.
- Composable `fallback()`, `transform()`, and `filter()` plugins.
- RSS is a plugin. Sources, transformations, feed providers, and renderers are extensible.
- Provider-driven, cached-on-demand retrieval with persistent transformation results.
- Public feeds by default; HTTP Basic or API-key authentication for private feeds and management.
- Effect Schema → HTTP API, OpenAPI, typed client, and Incur CLI commands.
- Memory and D1 storage implementations.

## Engine, server, managed cloud

- **Engine:** the embeddable library for source retrieval, transformations,
  caching, and feed generation.
- **Server:** the self-hostable application built on the engine. It provides
  HTTP access, authentication, and URL management. Run it locally or on your
  infrastructure, including Cloudflare Workers and D1.
- **Managed cloud:** the future paid service we operate, built on the same engine.
  It will own accounts, teams, per-account registrations, and billing.

The engine and server are implemented here. Managed cloud is planned for later.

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
bun run cli auth
# Press Enter for localhost; enter the FEEDBREW_API_KEY from .dev.vars.

bun run cli add https://www.youtube.com/@veritasium
bun run cli add https://www.youtube.com/@3blue1brown
bun run cli list
bun run cli get youtube --limit 10
```

Subscribe directly:

```text
http://localhost:8787/f/youtube/rss.xml
```

The example provides one public feed per URL and a public `youtube` aggregate.
`youtubeRSS()` retrieves videos and channel artwork; `hideShorts()` removes known Shorts.
`rss()` publishes eligible videos in newest-first order.
URL responses include generated feed paths. Set `YOUTUBE_API_KEY` in `.dev.vars`
to prefer the official API, with RSS as fallback. The API supplies duration and
livestream status; `hideLiveStreams()` hides known broadcasts in the example.

For a direct feed request:

```sh
curl 'http://localhost:8787/f/youtube/rss.xml'
```

## API

| Method | Path                           | Purpose                                        |
| ------ | ------------------------------ | ---------------------------------------------- |
| POST   | `/api/urls`                    | Register a URL and return generated feeds.     |
| GET    | `/api/urls?limit=50&after=ID`  | List URLs and feeds; response includes `next`. |
| GET    | `/api/urls/{id}`               | URL details and generated feed links.          |
| DELETE | `/api/urls/{id}`               | Delete the URL and retained items.             |
| GET    | `/api/feeds?limit=50&after=ID` | List individual and configured feeds.          |
| GET    | `/f/{id}/{format}`             | Render a plugin-defined feed.                  |
| GET    | `/f/{id}`                      | Redirect to the first installed renderer.      |
| GET    | `/openapi.json`                | Generated contract for this installation.      |
| GET    | `/health`                      | Health response.                               |

Management requests require the configured authentication adapter. Feeds are
public by default. Set a feed provider's `visibility: "private"` to require the
same authentication for its feeds.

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

With Spotify credentials configured, `open.spotify.com/show/{id}` and
`open.spotify.com/episode/{id}` URLs register a podcast show. Locale prefixes and
tracking queries resolve to the same canonical show; episode URLs resolve their
parent show. See [Spotify setup](packages/plugin/README.md#spotify-podcasts).

DELETE accepts a registered ID or a percent-encoded HTTP(S) URL in `{id}`.
Provider aliases resolve to an existing registration. An unregistered URL returns
`404`; deleting by URL never creates a registration. `feedbrew remove` handles encoding.

Feed `limit` defaults to 50 and accepts 1–100. Filtering and sorting happen before
the limit. Responses include deterministic ETags and support `If-None-Match`.
The Worker installs `rss()`, `matter()`, and `json()`: `/f/{id}/rss.xml` serves
RSS 2.0 with eligible videos in newest-first order, and `/f/{id}/feed.json`
serves feed information and transformed items as JSON. Both use the normal
request limit; RSS has no additional item cap.

`/f/{id}/matter.xml` is an opt-in Matter-compatible RSS format. Its build date
uses the current render time (one-second precision), so its ETag changes each
second even when content is unchanged. Retrieval and transformation caches stay
shared with RSS and JSON; those formats retain stable ETags. No item dates are
rewritten. Install it with `matter()` from `@feedbrew/plugin/matter`.

RSS uses `application/xml; charset=utf-8` and a compact RSS 2.0 structure:
CDATA titles and summaries, URL GUIDs, publish dates, and a channel image.

## Authentication

Choose an adapter in `createFeedBrew({ auth, ... })`:

```ts
import { httpBasic } from "@feedbrew/auth/http-basic"
import { apiKey } from "@feedbrew/auth/api-key"

const basic = httpBasic({ username: "admin", password: "your-password" })
const bearer = apiKey({ key: "your-api-key" })

// Authorization: Bearer KEY, or ?api_key=KEY for feed readers:
const readerCompatible = apiKey({ key: "your-api-key", query: "api_key" })

// A raw key in a custom header:
const customHeader = apiKey({ key: "your-api-key", header: { name: "x-api-key" } })
```

The API-key adapter defaults to `Authorization: Bearer KEY`. Query authentication
is disabled until a parameter name is configured. A custom header accepts the
raw key, or an explicit `scheme` prefix. Set `header: false` with `query` to use
query authentication only. If both are supplied, the header takes precedence;
invalid credentials fail rather than falling back to another transport.

The same configured credential authenticates management and every private feed.
API keys are application configuration. Update the configured key to rotate it.
OpenAPI security schemes and `WWW-Authenticate` challenges follow the adapter.
Authenticated feed responses use private caching, including conditional reads.

See [authentication adapters](packages/auth/README.md) for configuration and
custom-adapter contracts.

## CLI

The package provides the `feedbrew` executable. In this repository, use `bun run cli`:

```sh
bun run cli auth
bun run cli add https://www.youtube.com/@veritasium
bun run cli list
bun run cli get youtube --limit 10
bun run cli remove https://www.youtube.com/@veritasium
# remove also accepts the registered URL ID from add/list.
```

`auth` asks for the server URL first (pre-filled with your saved URL, or `http://localhost:8787` on first use),
then a masked API token. It verifies access before saving
`$XDG_CONFIG_HOME/feedbrew/config.json` or `~/.config/feedbrew/config.json`, with
user-only permissions. The CLI uses API-key authentication, Bearer by default.
For scripts, `FEEDBREW_URL` and `FEEDBREW_API_KEY` override saved settings.
All CLI commands support noninteractive use. Authenticate without prompts with
`feedbrew auth "$TOKEN" [--base-url URL]`; URL precedence is `--base-url`,
`FEEDBREW_URL`, the saved URL, then `http://localhost:8787`.
Bare `feedbrew auth` keeps the interactive prompts.

`list` returns all individual and configured feeds, following pagination.
`get` returns `{ id, title, description, link, image?, items }` as JSON by default and
requires the server's `json()` renderer. Items include local and upstream IDs,
timestamps, images, and provider metadata. `--limit` defaults to 50 (1–100).
Incur supports `--json` and `--format toon|json|yaml|md|jsonl` on all commands.

Generated API commands and the request gateway share the saved configuration:

```sh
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
Optional `FEEDBREW_API_KEY_HEADER` and `FEEDBREW_API_KEY_SCHEME` match custom API-key
header settings; custom headers default to the raw key. See [CLI details](packages/cli/README.md).

## Embed

The `feedbrew` SDK lives in `packages/sdk`. It exposes the engine through
`createFeedBrew()`, a Fetch handler, Promise APIs, and Effect services.

```ts
import { createFeedBrew } from "feedbrew"
import { httpBasic } from "@feedbrew/auth/http-basic"
import { memory } from "@feedbrew/storage/memory"
import { rss } from "@feedbrew/plugin/rss"
import { json } from "@feedbrew/plugin/json"
import { youtubeRSS } from "@feedbrew/plugin/youtube"

const feed = createFeedBrew({
  storage: memory(),
  auth: httpBasic({ username: "admin", password: "example-password" }),
  plugins: [youtubeRSS(), rss(), json()],
})

// Bun
const server = Bun.serve({ fetch: feed.handler })

// Hono: app.all("*", (c) => feed.handler(c.req.raw))

// On application shutdown:
server.stop()
await feed.dispose()
```

`feed.api` exposes in-process operations. They accept an explicit `Principal`
and apply the same policy as HTTP requests. `feed.layer` and `feedbrew/effect`
expose the Effect services for native Effect applications.

The engine owns one shared source catalog per storage instance. The server uses
the whole catalog. Embedding applications can pass authorized `sourceIds` to
`feed.api.render()`. Different selections share upstream retrieval and have
independently keyed feed snapshots. Managed cloud will own per-account
registrations and supply these selections. See
[application boundaries](packages/core/README.md#application-boundaries).

`sources()` is included by default and generates one public feed per URL.
Import it from `@feedbrew/plugin/sources` and include
`sources({ visibility: "private" })` to require authentication. Use `create()`
from `@feedbrew/plugin/create` to define a feed from selected sources, with its own
visibility setting.

Retrieval plugins include source artwork: `youtubeRSS()` reads the channel logo,
and `spotifyAPI()` reads the show profile image. Single-source feeds inherit it
across every renderer. Use `create({ ..., image: { url: "https://example.com/logo.png" } })`
for explicit aggregate artwork. Filtering is optional; install `hideShorts()` to
exclude known YouTube Shorts.

## Compose retrieval and transformations

```ts
import { transform, filter } from "feedbrew"
import { fallback } from "@feedbrew/plugin/fallback"
import { youtubeRSS, youtubeAPI, hideShorts, hideLiveStreams } from "@feedbrew/plugin/youtube"
import { rss } from "@feedbrew/plugin/rss"

const plugins = [
  fallback([youtubeAPI({ apiKey: "your-key" }), youtubeRSS()]),
  hideShorts(),
  hideLiveStreams({ replays: "hide" }),
  transform((item) => ({ ...item, title: item.title.trim() })),
  filter((item) => !item.title.includes("Sponsored")),
  rss(),
]
```

Fallback tries compatible backends in order for both URL resolution and content
retrieval. Rate-limit cooldowns persist across requests. Both YouTube backends
share canonical channel/video identities; validators remain backend-specific.
The API backend classifies Shorts through YouTube's generated Shorts/video
playlists. `hideShorts()` excludes confirmed Shorts; unmatched items keep their
previous classification or remain `unknown`. Configure `hideShorts({ unknown: "drop" })`
to exclude unclassified items too.

Items expose `duration` in milliseconds, or `null` when unknown. Spotify and the
YouTube API supply it; YouTube RSS does not. Older/custom plugin values may omit
it. Filter by duration with `filter((item) => item.duration != null && item.duration >= 10 * 60_000)`.
`hideLiveStreams()` hides upcoming, active, and completed broadcasts by default.
Use `replays: "keep"` to allow completed recordings. Items without usable
livestream metadata pass through, including RSS-only items.

Generic callbacks accept values or Promises. They run each render; supply an
explicit `{ id, revision }` as the second argument for persistent memoization.
See [plugin development](packages/plugin/README.md) for callback context,
freshness, retry behavior, and custom retrieval backends.

The server's Cloudflare example uses `toCloudflare(config)`. Its adapter owns one runtime
per invocation; D1 shares persistence and cache leases. `config.ts` is ordinary
application code imported by `src/index.ts`.

See [plugin development](packages/plugin/README.md),
[engine and storage architecture](packages/core/README.md), and
[the server on Cloudflare](packages/worker/README.md).

## Repository

```text
packages/
  core/       Schemas, services, plugin contracts, cache and feed engine
  api/        Effect HTTP contract, handlers, generated typed client
  sdk/        Public FeedBrew SDK: createFeedBrew, Fetch handler, Promise and Effect APIs
  plugin/     YouTube retrieval/branding, hideShorts, sources, create, fallback, RSS, JSON
  storage/    Memory and D1 adapters, SQL migrations
  auth/       HTTP Basic and API-key adapters
  adapter/    Cloudflare runtime adapter
  worker/     Self-hostable server for Cloudflare Workers and D1
  cli/        Authentication, URL management, feed reading, OpenAPI and HTTP commands
  tooling/    Vendored anti-slop rules
```

Workspace packages export TypeScript source for Bun, Wrangler, and TS-aware
bundlers. Dependencies and Effect's beta release are pinned in `bun.lock`.

Source and item common fields are SQL columns. Both use `upstream_key` for
provider identity and a generated local `id`. Generated IDs are 21-character
Nano IDs using only `A–Z`, `a–z`, and `0–9`, without prefixes. Individual feeds
reuse the source ID; aggregates use their configured IDs, such as `youtube`.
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

Every branch push runs GitHub Actions checks and tests. Successful runs on `main`
also migrate and deploy the Cloudflare Worker. See [deployment setup](packages/worker/README.md#deployment).

The Effect-tsgo integration is installed by `prepare`. Upgrade TypeScript,
Oxlint, `oxlint-tsgolint`, and `@effect/tsgo` together according to their supported
version matrix. Anti-slop sources and license are vendored under
`packages/tooling/anti-slop/` with an upstream revision.

## License

MIT.
