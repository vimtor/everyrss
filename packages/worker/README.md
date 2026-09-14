# Server on Cloudflare

This is the self-hostable server built on the FeedBrew engine, using Cloudflare
Workers and D1. Cloudflare is a deployment target for the server. The future
paid service is called **managed cloud**; see [terminology](../../README.md#engine-server-managed-cloud).

`src/config.ts` is ordinary application code. It imports the plugins and binds
D1 and API-key authentication. `src/index.ts` exports `toCloudflare(config)`.
Feeds are public by default; management uses `Authorization: Bearer KEY` with
`FEEDBREW_API_KEY`. Set `visibility: "private"` on `sources()` or a `create()` feed
to require the same authentication. To enable query-string authentication, add
`query: "api_key"` to `apiKey()` in the config; see [adapter options](../auth/README.md).

The example installs `youtubeRSS()` for videos and channel logos, `hideShorts()`
for optional Shorts filtering, `hideLiveStreams()` for known broadcasts,
`rss()` for RSS 2.0, `matter()` for Matter-compatible RSS, and `json()`
for JSON output. All formats return eligible videos in newest-first order
using the normal request limit. Feeds are available at `/f/{id}/rss.xml`,
`/f/{id}/matter.xml`, and `/f/{id}/feed.json`. Configure the CLI with `bun run cli auth`, then use `add`,
`list`, `get`, and `remove`; see [CLI usage](../cli/README.md).

Matter output refreshes `lastBuildDate` on every render at one-second precision,
without bypassing content caches or changing item dates. Standard RSS and JSON
keep stable ETags; `/f/{id}` still redirects to standard RSS. Replace existing
Matter subscriptions with their `matter.xml` URL to use this behavior. There is
no longer a hardcoded Lourlo build-date override in standard RSS.

## Local development

From the repository root:

```sh
bun install
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
bun run dev
```

`dev` applies `packages/storage/migrations` to local D1 and starts Wrangler.
The database survives restarts. Change the local API key in `.dev.vars`; this
file is ignored by Git. `bun run types` regenerates environment declarations.

Optional `YOUTUBE_API_KEY` enables `fallback([youtubeAPI(...), youtubeRSS()])`
from `@feedbrew/plugin/fallback` in the example config. The API is preferred so
duration and live status are available; RSS is the key-free fallback. Both supply
channel artwork and normalize to the same channel/item identities. RSS supplies
neither duration nor live status. The livestream filter passes through items
without live metadata. The API uses YouTube's generated Shorts/video playlists
to classify items for `hideShorts()`. Missing classification playlists are
inconclusive; known labels are retained and unclassified items pass through by default.

For a YouTube API key:

1. Create/select a project in <https://console.cloud.google.com/>.
2. Enable **YouTube Data API v3**.
3. Create an API key under **APIs & Services → Credentials**, restricted to
   **YouTube Data API v3**. Public channel/video reads require no user OAuth.
4. From the repository root, save the production secret:

   ```sh
   bunx wrangler secret put YOUTUBE_API_KEY --cwd packages/worker
   ```

For local Wrangler, set `YOUTUBE_API_KEY` in ignored `packages/worker/.dev.vars`.
An uncached channel refresh uses a channel lookup, an uploads-playlist request,
and up to two batches of video details: 50 current uploads plus up to 50 retained
videos outside the uploads page. Oldest retained observations are rechecked first;
videos confirmed unavailable are removed. Two additional playlist requests
classify Shorts and regular videos, with up to 50 entries each. No search
requests are needed.
See [Google's API setup and quota guide](https://developers.google.com/youtube/v3/getting-started).

Optional `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` (both required) enable
Spotify podcast shows and episode URLs with market `ES`. Create a Web API app
at <https://developer.spotify.com/dashboard> using a Premium account, then set
the secrets from `packages/worker`:

```sh
bunx wrangler secret put SPOTIFY_CLIENT_ID
bunx wrangler secret put SPOTIFY_CLIENT_SECRET
```

For local development, add them to ignored `.dev.vars`. These credentials use
server-to-server client credentials; no callback or user OAuth login is needed.
Register a show with `bun run cli add https://open.spotify.com/show/SHOW_ID` from
the repository root. Its RSS, Matter, and JSON links appear in the result.
Spotify shows get their own feeds and do not join the YouTube aggregate.
`spotifyAPI()` retrieves show profile artwork alongside up to 100 episode slots per refresh, caches them for 15 minutes,
and skips unavailable episodes. See [Spotify plugin details](../plugin/README.md#spotify-podcasts).

## Adapter decision

`toCloudflare()` constructs and disposes an Effect runtime within each fetch
invocation. Requests await cache-through work; D1 coordinates separate
invocations through expiring leases. This avoids sharing request-bound I/O
between Worker invocations.

The adapter is the integration boundary for future scheduled handlers or
durable execution. The engine and standard `handler(Request)` remain reusable
by Bun, Hono, and other Fetch-compatible hosts.

## Deployment

The current instance is <https://feedbrew.sh>. The custom domain is declared in
`wrangler.jsonc`; Cloudflare manages its DNS and TLS certificate.
`wrangler.jsonc` targets Victor Navarro's account (`9f9cd6a847d11de7829a694fa7eacbf9`)
and the `myfeed` D1 database (`2177ce4e-4217-49c2-95b0-d3beafe16370`).
The existing Worker is named `myfeed`; its original
<https://myfeed.victor-navarro-f9c.workers.dev> URLs also serve the same catalog.
`FEEDBREW_API_KEY` is a Worker secret. Subsequent deployments retain it.

Every branch push runs `.github/workflows/deploy.yml`: install pinned dependencies,
then run static checks and Bun tests. Successful runs on `main` additionally apply
remote D1 migrations, deploy, and check `/health`. Each branch has its own CI queue;
production deployments remain serialized. Manual runs are also available from
GitHub Actions; only `main` can deploy.

GitHub Actions uses the repository secret `CLOUDFLARE_API_TOKEN`. Create a
Cloudflare API token scoped to this account with **Workers Scripts: Edit**,
**D1: Edit**, and **Account Settings: Read**, then save it with:

```sh
gh secret set CLOUDFLARE_API_TOKEN --repo vimtor/myfeed
```

`FEEDBREW_API_KEY` remains in Cloudflare and is retained by each deployment.

For a manual deployment, after `bun install` at the repository root, run from
`packages/worker`:

```sh
bunx wrangler d1 migrations apply myfeed --remote
bunx wrangler deploy
```

To rotate the API token, run `bunx wrangler secret put FEEDBREW_API_KEY`, then
update CLI credentials with `feedbrew auth "$TOKEN" --base-url https://feedbrew.sh`.

For your own instance, set your Worker `name` and `account_id`, replace or remove
the custom-domain route, and create a database with `bunx wrangler d1 create feedbrew`.
Set its `database_name` and `database_id` in `wrangler.jsonc`; use that database name
in the migration commands and scripts. Configure your `FEEDBREW_API_KEY` secret,
apply remote migrations, and deploy.
The supplied development scripts operate locally. Production deployment runs
on `main` pushes or through the explicit commands above.
