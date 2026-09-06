import { Clock, Effect, Layer } from "effect"
import { Storage, StorageError } from "@myfeed/core"
import type { CacheEntry, Item, ReadToken, Source } from "@myfeed/core"

// oxlint-disable-next-line effecttsgo/lazy-effect -- Each factory call must allocate a distinct storage layer identity.
export function memory() {
  return Layer.sync(Storage, () => {
    const sources = new Map<string, Source>()
    const items = new Map<string, readonly Item[]>()
    const cache = new Map<string, CacheEntry>()
    const leases = new Map<string, { owner: string; until: number }>()
    const tokens = new Map<string, ReadToken>()
    const cooldowns = new Map<string, number>()
    let nextItemId = 1

    return Storage.of({
      listSources: Effect.sync(() =>
        structuredClone([...sources.values()].sort((a, b) => a.id.localeCompare(b.id))),
      ),
      getSource: (id) => Effect.sync(() => structuredClone(sources.get(id))),
      createSource: Effect.fn("Memory.createSource")(function* (source) {
        const existing = [...sources.values()].find(
          (entry) => entry.provider === source.provider && entry.upstreamKey === source.upstreamKey,
        )
        if (existing) return structuredClone(existing)
        if (sources.has(source.id))
          return yield* new StorageError({ message: "Source ID already exists" })
        sources.set(source.id, structuredClone(source))
        return source
      }),
      deleteSource: (id) =>
        Effect.sync(() => {
          items.delete(id)
          for (const [digest, token] of tokens) if (token.feedId === id) tokens.delete(digest)
          return sources.delete(id)
        }),
      readItems: (sourceId) => Effect.sync(() => structuredClone(items.get(sourceId) ?? [])),
      writeItems: Effect.fn("Memory.writeItems")(function* (sourceId, incoming) {
        if (incoming.some((item) => item.sourceId !== sourceId))
          return yield* new StorageError({ message: "Items belong to another source" })
        if (!sources.has(sourceId)) return
        const merged = new Map((items.get(sourceId) ?? []).map((item) => [item.upstreamKey, item]))
        for (const item of incoming) {
          const previous = merged.get(item.upstreamKey)
          if (item.updatedAt >= (previous?.updatedAt ?? -Infinity)) {
            merged.set(item.upstreamKey, {
              ...structuredClone(item),
              id: previous?.id ?? nextItemId++,
            })
          }
        }
        items.set(
          sourceId,
          [...merged.values()]
            .sort(
              (a, b) => b.publishedAt - a.publishedAt || a.upstreamKey.localeCompare(b.upstreamKey),
            )
            .slice(0, 1000),
        )
      }),
      getCache: (cacheKey) => Effect.sync(() => structuredClone(cache.get(cacheKey))),
      putCache: Effect.fn("Memory.putCache")(function* (entry, owner) {
        const lease = leases.get(entry.cacheKey)
        if (!lease || lease.owner !== owner || lease.until <= (yield* Clock.currentTimeMillis))
          return false
        cache.set(entry.cacheKey, structuredClone(entry))
        return true
      }),
      claimCache: (cacheKey, owner, now, until) =>
        Effect.sync(() => {
          const lease = leases.get(cacheKey)
          if (lease && lease.until > now) return false
          leases.set(cacheKey, { owner, until })
          return true
        }),
      releaseCache: (cacheKey, owner) =>
        Effect.sync(() => {
          if (leases.get(cacheKey)?.owner === owner) leases.delete(cacheKey)
        }),
      pruneCache: (before) =>
        Effect.sync(() => {
          for (const [cacheKey, entry] of cache) {
            if (entry.updatedAt < before && entry.freshUntil < before && !leases.has(cacheKey))
              cache.delete(cacheKey)
          }
        }),
      getCooldown: (backendKey) => Effect.sync(() => cooldowns.get(backendKey) ?? 0),
      setCooldown: (backendKey, until) =>
        Effect.sync(() => {
          cooldowns.set(backendKey, Math.max(until, cooldowns.get(backendKey) ?? 0))
        }),
      createToken: (token) =>
        Effect.sync(() => {
          tokens.set(token.digest, structuredClone(token))
        }),
      findToken: (digest) => Effect.sync(() => structuredClone(tokens.get(digest))),
      deleteToken: (id) =>
        Effect.sync(() => {
          for (const [digest, token] of tokens) if (token.id === id) return tokens.delete(digest)
          return false
        }),
    })
  })
}
