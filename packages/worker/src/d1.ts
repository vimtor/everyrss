import { Clock, Effect, Random, Schema } from "effect"
import { NotFound, StorageError } from "@everyrss/core"
import { Item } from "@everyrss/core"
import type { Store, StoredSource } from "@everyrss/core"

interface Row {
  id: string
  provider: string
  key: string
  url: string
  name: string
  image: string | null
  links: string
  items: string
  feed: string | null
  refreshed_at: number | null
  created_at: number
  failures: number
  blocked: number
}

const hour = 3_600_000

const items = Schema.decodeSync(Schema.fromJsonString(Schema.Array(Item)))
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Item)))
const Links = Schema.fromJsonString(Schema.Array(Schema.String))
const links = Schema.decodeSync(Links)
const linksJson = Schema.encodeSync(Links)

const source = (row: Row): StoredSource => ({
  id: row.id,
  provider: row.provider,
  key: row.key,
  url: row.url,
  name: row.name,
  image: row.image,
  links: links(row.links),
  items: items(row.items),
  feed: row.feed === null ? null : items(row.feed),
  refreshedAt: row.refreshed_at,
  createdAt: row.created_at,
})

const chunks = <A>(values: readonly A[], size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  )

/** The engine's store on D1, plus the hosting queries the Worker needs. */
export function d1(db: D1Database) {
  const run = <A>(what: string, query: () => Promise<A>) =>
    Effect.tryPromise({
      try: query,
      catch: () => new StorageError({ message: `Could not ${what}` }),
    })

  const store: Store = {
    getAlias: (alias) =>
      run("read an alias", () =>
        db
          .prepare("SELECT source_id FROM aliases WHERE alias = ?")
          .bind(alias)
          .first<string>("source_id"),
      ).pipe(Effect.map((id) => id ?? undefined)),
    putAlias: (alias, id) =>
      run("save an alias", () =>
        db
          .prepare("INSERT OR REPLACE INTO aliases (alias, source_id) VALUES (?, ?)")
          .bind(alias, id)
          .run(),
      ).pipe(Effect.asVoid),
    getSource: Effect.fn("d1.getSource")(function* (id) {
      const row = yield* run("read a source", () =>
        db.prepare("SELECT * FROM sources WHERE id = ?").bind(id).first<Row>(),
      )
      if (row?.blocked) return yield* new NotFound({ message: "This feed is no longer available" })
      return row ? source(row) : undefined
    }),
    putSource: Effect.fn("d1.putSource")(function* (value) {
      // Spread refreshes over 54-66 minutes so they don't bunch up.
      const jitter = 0.9 + (yield* Random.next) * 0.2
      const refreshAt = value.refreshedAt === null ? 0 : value.refreshedAt + hour * jitter
      yield* run("save a source", () =>
        db
          .prepare(
            `INSERT INTO sources (id, provider, key, url, name, image, links, items, feed, refreshed_at, created_at, refresh_at, read_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, image = excluded.image, links = excluded.links, items = excluded.items,
               feed = excluded.feed, refreshed_at = excluded.refreshed_at, refresh_at = excluded.refresh_at,
               failures = 0, last_error = NULL`,
          )
          .bind(
            value.id,
            value.provider,
            value.key,
            value.url,
            value.name,
            value.image,
            linksJson(value.links),
            json(value.items),
            value.feed === null ? null : json(value.feed),
            value.refreshedAt,
            value.createdAt,
            refreshAt,
            value.createdAt,
          )
          .run(),
      )
    }),
    getResults: (keys) =>
      Effect.forEach(chunks(keys, 90), (chunk) =>
        run("read step results", () =>
          db
            .prepare(
              `SELECT key, value FROM results WHERE key IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk)
            .all<{ key: string; value: string }>(),
        ),
      ).pipe(
        Effect.map(
          (pages) =>
            new Map(pages.flatMap((page) => page.results.map((row) => [row.key, row.value]))),
        ),
      ),
    putResults: Effect.fn("d1.putResults")(function* (entries) {
      const now = yield* Clock.currentTimeMillis
      const insert = db.prepare(
        "INSERT OR REPLACE INTO results (key, value, created_at) VALUES (?, ?, ?)",
      )
      yield* run("save step results", () =>
        db.batch([...entries].map(([key, value]) => insert.bind(key, value, now))),
      )
    }),
  }

  return {
    store,
    count: run("count sources", () =>
      db.prepare("SELECT count(*) AS count FROM sources").first<number>("count"),
    ).pipe(Effect.map((count) => count ?? 0)),
    due: (now: number, limit: number) =>
      run("list due sources", () =>
        db
          .prepare(
            "SELECT * FROM sources WHERE blocked = 0 AND refresh_at <= ? ORDER BY refresh_at LIMIT ?",
          )
          .bind(now, limit)
          .all<Row>(),
      ).pipe(
        Effect.map((page) =>
          page.results.map((row) => ({ ...source(row), failures: row.failures })),
        ),
      ),
    /** Keep the feed as it was and try again later, backing off up to a day. */
    failed: (id: string, failures: number, error: string, now: number) =>
      run("record a failure", () =>
        db
          .prepare("UPDATE sources SET failures = ?, last_error = ?, refresh_at = ? WHERE id = ?")
          .bind(failures + 1, error, now + Math.min(24 * hour, 5 * 60_000 * 2 ** failures), id)
          .run(),
      ).pipe(Effect.asVoid),
    /** Writes at most once an hour per feed, however often it's read. */
    read: (id: string, now: number) =>
      run("mark a read", () =>
        db
          .prepare("UPDATE sources SET read_at = ? WHERE id = ? AND read_at < ?")
          .bind(now, id, now - hour)
          .run(),
      ).pipe(Effect.asVoid),
    /** Remove feeds nobody read since `before`, and step results older than that. */
    evict: (before: number) =>
      run("remove unread sources", () =>
        db.batch([
          db.prepare("DELETE FROM sources WHERE read_at < ? AND blocked = 0").bind(before),
          db.prepare("DELETE FROM results WHERE created_at < ?").bind(before),
        ]),
      ).pipe(Effect.asVoid),
  }
}
