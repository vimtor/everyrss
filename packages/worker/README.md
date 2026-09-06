# Cloudflare example

`src/config.ts` is ordinary application code. It imports the plugins and binds
D1 and HTTP Basic authentication. `src/index.ts` exports `toCloudflare(config)`.

## Local development

From the repository root:

```sh
bun install
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
bun run dev
```

`dev` applies `packages/storage/migrations` to local D1 and starts Wrangler.
The database survives restarts. Change the local password in `.dev.vars`; this
file is ignored by Git. `bun run types` regenerates environment declarations.

Optional `YOUTUBE_API_KEY` enables `fallback([youtubeRSS(), youtubeAPI(...)])` in
the example config. RSS stays first. Each backend uses its own validators and
both normalize to the same channel/item identities.

## Adapter decision

`toCloudflare()` constructs and disposes an Effect runtime within each fetch
invocation. Requests await cache-through work; D1 coordinates separate
invocations through expiring leases. This avoids sharing request-bound I/O
between Worker invocations.

The adapter is the integration boundary for future scheduled handlers or
durable execution. The engine and standard `handler(Request)` remain reusable
by Bun, Hono, and other Fetch-compatible hosts.

## Self-hosting on Cloudflare

When deploying your own instance, create a D1 database, replace the local-only
placeholder `database_id` in `wrangler.jsonc`, configure `MYFEED_PASSWORD` as a
Wrangler secret, apply migrations with `--remote`, then deploy with Wrangler.
The supplied development scripts operate locally.
