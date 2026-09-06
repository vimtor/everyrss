import type { D1Database } from "@cloudflare/workers-types"
import { Clock, Effect, Layer, Schema } from "effect"
import {
  CacheEntry,
  Image,
  Item,
  JsonObject,
  ReadToken,
  Source,
  Storage,
  StorageError,
} from "@myfeed/core"

const sourceColumns =
  "id, provider, upstream_key AS upstreamKey, url, name, created_at AS createdAt, updated_at AS updatedAt"
const itemColumns =
  "id, source_id AS sourceId, upstream_key AS upstreamKey, url, title, description, author, published_at AS publishedAt, updated_at AS updatedAt, image, metadata"
const ItemRow = Schema.Struct({
  ...Item.fields,
  image: Schema.NullOr(Schema.fromJsonString(Image)),
  metadata: Schema.fromJsonString(JsonObject),
})
const encodeImage = Schema.encodeSync(Schema.fromJsonString(Image))
const encodeMetadata = Schema.encodeSync(Schema.fromJsonString(JsonObject))
const call = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: () => new StorageError({ message: "Database operation failed" }),
  })
const decode = <A, E>(schema: Schema.Codec<A, E>) => Schema.decodeUnknownEffect(schema)
const databaseError = () => new StorageError({ message: "Database contains invalid data" })

export function cloudflareD1(db: D1Database) {
  return Layer.succeed(
    Storage,
    Storage.of({
      listSources: Effect.gen(function* () {
        const result = yield* call(() =>
          db.prepare(`SELECT ${sourceColumns} FROM sources ORDER BY id`).all(),
        )
        return yield* decode(Schema.Array(Source))(result.results).pipe(
          Effect.mapError(databaseError),
        )
      }).pipe(Effect.withSpan("D1.listSources")),
      getSource: Effect.fn("D1.getSource")(function* (id) {
        const row = yield* call(() =>
          db.prepare(`SELECT ${sourceColumns} FROM sources WHERE id = ?`).bind(id).first(),
        )
        if (row === null) return undefined
        return yield* decode(Source)(row).pipe(Effect.mapError(databaseError))
      }),
      createSource: Effect.fn("D1.createSource")(function* (source) {
        const result = yield* call(() =>
          db.batch([
            db
              .prepare(`INSERT INTO sources (id, provider, upstream_key, url, name, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(provider, upstream_key) DO NOTHING`)
              .bind(
                source.id,
                source.provider,
                source.upstreamKey,
                source.url,
                source.name,
                source.createdAt,
                source.updatedAt,
              ),
            db
              .prepare(
                `SELECT ${sourceColumns} FROM sources WHERE provider = ? AND upstream_key = ?`,
              )
              .bind(source.provider, source.upstreamKey),
          ]),
        )
        return yield* decode(Source)(result[1]?.results[0]).pipe(Effect.mapError(databaseError))
      }),
      deleteSource: Effect.fn("D1.deleteSource")(function* (id) {
        const result = yield* call(() =>
          db.batch([
            db.prepare("DELETE FROM sources WHERE id = ?").bind(id),
            db.prepare("DELETE FROM read_tokens WHERE feed_id = ?").bind(id),
          ]),
        )
        return (result[0]?.meta.changes ?? 0) > 0
      }),
      readItems: Effect.fn("D1.readItems")(function* (sourceId) {
        const result = yield* call(() =>
          db
            .prepare(
              `SELECT ${itemColumns} FROM items WHERE source_id = ? ORDER BY published_at DESC, upstream_key LIMIT 1000`,
            )
            .bind(sourceId)
            .all(),
        )
        const rows = yield* decode(Schema.Array(ItemRow))(result.results).pipe(
          Effect.mapError(databaseError),
        )
        return rows.map(({ image, ...item }): Item => (image === null ? item : { ...item, image }))
      }),
      writeItems: Effect.fn("D1.writeItems")(function* (sourceId, items) {
        if (items.some((item) => item.sourceId !== sourceId))
          return yield* new StorageError({ message: "Items belong to another source" })
        const statements = items.map((item) =>
          db
            .prepare(`INSERT INTO items
        (source_id, upstream_key, url, title, description, author, published_at, updated_at, image, metadata)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?)
        ON CONFLICT(source_id, upstream_key) DO UPDATE SET
          url = excluded.url, title = excluded.title, description = excluded.description, author = excluded.author,
          published_at = excluded.published_at, updated_at = excluded.updated_at, image = excluded.image, metadata = excluded.metadata
        WHERE excluded.updated_at >= items.updated_at`)
            .bind(
              sourceId,
              item.upstreamKey,
              item.url,
              item.title,
              item.description,
              item.author,
              item.publishedAt,
              item.updatedAt,
              item.image === undefined ? null : encodeImage(item.image),
              encodeMetadata(item.metadata),
              sourceId,
            ),
        )
        statements.push(
          db
            .prepare(`DELETE FROM items WHERE source_id = ? AND id NOT IN (
        SELECT id FROM items WHERE source_id = ? ORDER BY published_at DESC, upstream_key LIMIT 1000
      )`)
            .bind(sourceId, sourceId),
        )
        yield* call(() => db.batch(statements))
      }),
      getCache: Effect.fn("D1.getCache")(function* (cacheKey) {
        const row = yield* call(() =>
          db
            .prepare(
              "SELECT cache_key AS cacheKey, value, fresh_until AS freshUntil, updated_at AS updatedAt FROM cache_entries WHERE cache_key = ? AND value IS NOT NULL",
            )
            .bind(cacheKey)
            .first(),
        )
        if (row === null) return undefined
        return yield* decode(CacheEntry)(row).pipe(Effect.mapError(databaseError))
      }),
      putCache: Effect.fn("D1.putCache")(function* (entry, owner) {
        const now = yield* Clock.currentTimeMillis
        const result = yield* call(() =>
          db
            .prepare(
              "UPDATE cache_entries SET value = ?, fresh_until = ?, updated_at = ? WHERE cache_key = ? AND owner = ? AND lease_until > ?",
            )
            .bind(entry.value, entry.freshUntil, entry.updatedAt, entry.cacheKey, owner, now)
            .run(),
        )
        return result.meta.changes > 0
      }),
      claimCache: Effect.fn("D1.claimCache")(function* (cacheKey, owner, now, until) {
        const result = yield* call(() =>
          db
            .prepare(`INSERT INTO cache_entries (cache_key, owner, lease_until) VALUES (?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until WHERE cache_entries.lease_until <= ?`)
            .bind(cacheKey, owner, until, now)
            .run(),
        )
        return result.meta.changes > 0
      }),
      releaseCache: Effect.fn("D1.releaseCache")(function* (cacheKey, owner) {
        yield* call(() =>
          db
            .prepare(
              "UPDATE cache_entries SET owner = NULL, lease_until = 0 WHERE cache_key = ? AND owner = ?",
            )
            .bind(cacheKey, owner)
            .run(),
        )
      }),
      pruneCache: Effect.fn("D1.pruneCache")(function* (before) {
        const now = yield* Clock.currentTimeMillis
        yield* call(() =>
          db
            .prepare(
              "DELETE FROM cache_entries WHERE updated_at < ? AND fresh_until < ? AND lease_until < ?",
            )
            .bind(before, before, now)
            .run(),
        )
      }),
      getCooldown: Effect.fn("D1.getCooldown")(function* (backendKey) {
        const row = yield* call(() =>
          db
            .prepare("SELECT retry_at FROM backend_cooldowns WHERE backend_key = ?")
            .bind(backendKey)
            .first(),
        )
        if (row === null) return 0
        return (yield* decode(Schema.Struct({ retry_at: Schema.Finite }))(row).pipe(
          Effect.mapError(databaseError),
        )).retry_at
      }),
      setCooldown: Effect.fn("D1.setCooldown")(function* (backendKey, until) {
        yield* call(() =>
          db
            .prepare(`INSERT INTO backend_cooldowns (backend_key, retry_at) VALUES (?, ?)
        ON CONFLICT(backend_key) DO UPDATE SET retry_at = MAX(backend_cooldowns.retry_at, excluded.retry_at)`)
            .bind(backendKey, until)
            .run(),
        )
      }),
      createToken: Effect.fn("D1.createToken")(function* (token) {
        yield* call(() =>
          db
            .prepare(
              "INSERT INTO read_tokens (id, feed_id, digest, created_at) VALUES (?, ?, ?, ?)",
            )
            .bind(token.id, token.feedId, token.digest, token.createdAt)
            .run(),
        )
      }),
      findToken: Effect.fn("D1.findToken")(function* (digest) {
        const row = yield* call(() =>
          db
            .prepare(
              "SELECT id, feed_id AS feedId, digest, created_at AS createdAt FROM read_tokens WHERE digest = ?",
            )
            .bind(digest)
            .first(),
        )
        if (row === null) return undefined
        return yield* decode(ReadToken)(row).pipe(Effect.mapError(databaseError))
      }),
      deleteToken: Effect.fn("D1.deleteToken")(function* (id) {
        const result = yield* call(() =>
          db.prepare("DELETE FROM read_tokens WHERE id = ?").bind(id).run(),
        )
        return result.meta.changes > 0
      }),
    }),
  )
}
