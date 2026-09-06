# myfeed

- Bun workspaces. Implementation lives under `packages/`.
- `bun run check`: Oxlint, TypeScript, Effect diagnostics. `bun run format`: writes formatting.
- Core operations return Effects; provide infrastructure at application boundaries.
- Use Effect Schema at external boundaries and typed errors for expected failures.
- Public API registers URLs; canonical sources stay internal. Plugins define feeds; RSS is a renderer plugin.
- Retrieval backends share canonical identities. Compose ordered alternatives with `fallback()`.
- URL registration accepts only a URL; configuration belongs in plugins.
- One shared source catalog per storage instance. Hosting owns registrations and authorized source selection.
- Use upstreamKey for provider identity, id for local identity, and cacheKey for cached computations.
- Common source/item fields are columns. Images and provider metadata are JSON objects.
- Provider freshness drives cache-through reads. Publish only complete successful results.
- The Cloudflare adapter owns its runtime lifecycle. `config.ts` is an ordinary imported module.
- Write meaningful Bun tests with injected HTTP, clock, storage, and identity services.
- Use local Wrangler for development. Deployment is a separate operator action.
