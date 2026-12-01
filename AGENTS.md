# everyrss

- `packages/core` (`@everyrss/core`): the engine and built-in plugins. No Cloudflare or database code.
- `packages/worker`: everyrss.com on Cloudflare Workers and D1. Routes, limits, scheduled refresh, edge cache.
- `packages/cli` (`everyrss`): prints a feed locally with the in-memory store.
- Plugins register providers (sources), steps (filters and transforms) and formats. Keep new behaviour a plugin.
- A provider's `id` is the first path segment of its feeds: `/{provider}/{ref}/{format file}`.
- Steps run once per refresh, in memory. Only steps with a `version` save results, for expensive work.
- Reads never fetch upstream unless a source has never been fetched. The Worker's cron does refreshes.
- Hosting concerns (schedule, limits, takedowns, unread eviction) stay in the Worker, not the engine.
- Core operations return Effects. Use Effect Schema at external boundaries and typed errors for expected failures.
- `bun run check`: Oxlint, TypeScript and Effect diagnostics. `bun run format` writes formatting. `bun run test`.
- Tests use injected HTTP (`test/fixtures.ts`) and the memory store, never the network.
- Use local Wrangler for development. Deployment is a separate operator action.
