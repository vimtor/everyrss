import { Effect, Schema } from "effect"
import { StorageError } from "everyrss/effect"
import { d1Store } from "everyrss/effect/store"

const hour = 3_600_000

/** Spreads refreshes over 54-66 minutes so they don't bunch up, the same way for a source each time. */
const jitter = (id: string) => {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return 0.9 + ((hash % 1000) / 1000) * 0.2
}

const Due = Schema.Array(Schema.Struct({ id: Schema.String, failures: Schema.Finite }))
const Count = Schema.Array(Schema.Struct({ count: Schema.Finite }))

/** The engine's D1 store, plus what hosting everyrss.com needs: schedules, takedowns and eviction. */
export function hosting(db: D1Database) {
  const store = d1Store(db, {
    // Takedowns: blocked feeds read as gone, so they aren't added again.
    available: "blocked = 0",
    columns: (source) => {
      const refreshAt =
        source.refreshedAt === null ? 0 : source.refreshedAt + hour * jitter(source.id)
      return {
        insert: { refresh_at: refreshAt, read_at: source.createdAt },
        update: { refresh_at: refreshAt, failures: 0, last_error: null },
      }
    },
  })
  const run = <A>(what: string, query: () => Promise<A>) =>
    Effect.tryPromise({
      try: query,
      catch: () => new StorageError({ message: `Could not ${what}` }),
    })
  const rows =
    <A>(schema: Schema.Decoder<A>, what: string) =>
    (page: { readonly results: readonly object[] }) =>
      Schema.decodeEffect(schema)(page.results).pipe(
        Effect.mapError(() => new StorageError({ message: `Stored ${what} are invalid` })),
      )

  return {
    store,
    count: run("count sources", () =>
      db.prepare("SELECT count(*) AS count FROM sources").all(),
    ).pipe(
      Effect.flatMap(rows(Count, "counts")),
      Effect.map((result) => result[0]?.count ?? 0),
    ),
    /** Sources whose refresh is due, with how many times in a row they failed. */
    due: Effect.fn("hosting.due")(function* (now: number, limit: number) {
      const due = yield* run("list due sources", () =>
        db
          .prepare(
            "SELECT id, failures FROM sources WHERE blocked = 0 AND refresh_at <= ? ORDER BY refresh_at LIMIT ?",
          )
          .bind(now, limit)
          .all(),
      ).pipe(Effect.flatMap(rows(Due, "schedules")))
      const sources = yield* Effect.forEach(due, ({ id, failures }) =>
        store.getSource(id).pipe(
          Effect.map((source) => (source ? [{ ...source, failures }] : [])),
          Effect.catchTag("NotFound", () => Effect.succeed([])),
        ),
      )
      return sources.flat()
    }),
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
