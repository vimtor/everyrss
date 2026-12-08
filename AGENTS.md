# everyrss

- `packages/core` (`everyrss` on npm): the engine, built-in plugins, stores and the CLI. No Cloudflare imports: `d1Store` takes any database with D1's interface, and `durableObjectStore` any Durable Object `SqlStorage`.
- Three entry points: `everyrss` (Promise) and `everyrss/effect` (Effect), each exporting namespaces per concept: `Engine`, `Server`, `Feed`, `YouTube`, `Spotify`, `ApplePodcasts`, `Twitch`, `Format`, `Filter`, `Transform`, `Step`, `Backend`, `Store`, `Provider`, `Plugin` (and `Http` in Effect); plus `everyrss/testing` with fake HTTP, a memory store and `testEngine()` for plugin authors. Namespace modules live in `src/api/` and `src/effect/`; nothing in `everyrss` takes or returns an Effect. Internals (`engine.ts`, `plugin-core.ts`, `store-core.ts`) are Effect-based.
- `packages/web`: everyrss.com, one example built on the package, on Cloudflare Workers and D1. Routes, limits, scheduled refresh, edge cache.
- `examples/`: small apps built on the package, such as `custom-feed` (Hono).
- Plugins register providers (sources), steps (filters and transforms) and formats. Keep new behaviour a plugin.
- A provider's `id` is the first path segment of its feeds: `/{provider}/{ref}/{format file}`.
- Steps run once per refresh, in memory. Only steps with a `version` save results, for expensive work.
- Reads never fetch upstream unless a source has never been fetched. The Worker's cron does refreshes.
- Hosting concerns (schedule, limits, takedowns, unread eviction) stay in the Worker, not the engine.
- Core operations return Effects. Use Effect Schema at external boundaries and typed errors for expected failures.
- `bun run check`: Oxlint, TypeScript and Effect diagnostics. `bun run format` writes formatting. `bun run test`.
- Tests use injected HTTP (`test/fixtures.ts`) and the memory store, never the network.
- Use local Wrangler for development. Deployment is a separate operator action.
