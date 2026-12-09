import { Effect, Schema } from "effect"
import { StorageError, Store } from "everyrss/effect"

const hour = 3_600_000

/** Spreads refreshes over 54-66 minutes so they don't bunch up, the same way for a source each time. */
const jitter = (id: string) => {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return 0.9 + ((hash % 1000) / 1000) * 0.2
}

const Due = Schema.Array(Schema.Struct({ id: Schema.String, failures: Schema.Finite }))
const Count = Schema.Array(Schema.Struct({ count: Schema.Finite }))

/**
 * The source a step's saved state is kept for. State keys are `step@version#scope`, and a scope is
 * a source's id, or `feed:id/` and one in a custom feed; other step results have no `#`.
 */
const scope = "substr(results.key, instr(results.key, '#') + 1)"
const stateOf = `CASE WHEN ${scope} LIKE 'feed:%' THEN substr(${scope}, instr(${scope}, '/') + 1) ELSE ${scope} END`
const isState = "instr(results.key, '#') > 0"

/** Feeds are refreshed about once an hour, so two missed cycles make one stale. */
const staleAfter = 2 * hour

/** Rows of each troubled list the status page shows; the counts cover the rest. */
const perPage = 20

/** The status page's two activity rows: refreshes in the last hour and new feeds in the last day. */
const refreshSlot = 2 * 60_000
const addedSlot = hour

/** Counts per slot back from `now`, oldest first, from rows numbered newest first. */
const slotted = (slots: readonly { slot: number; count: number }[], length: number) => {
  const counts = Array.from({ length }, () => 0)
  for (const { slot, count } of slots) {
    const index = length - 1 - Math.max(0, slot)
    if (index >= 0) counts[index] = (counts[index] ?? 0) + count
  }
  return counts
}

const Totals = Schema.Array(
  Schema.Struct({
    total: Schema.Finite,
    blocked: Schema.NullOr(Schema.Finite),
    last: Schema.NullOr(Schema.Finite),
    hour: Schema.NullOr(Schema.Finite),
    day: Schema.NullOr(Schema.Finite),
    stale: Schema.NullOr(Schema.Finite),
    failing: Schema.NullOr(Schema.Finite),
  }),
)
const Slots = Schema.Array(Schema.Struct({ slot: Schema.Finite, count: Schema.Finite }))
const Providers = Schema.Array(Schema.Struct({ provider: Schema.String, count: Schema.Finite }))
const Troubled = Schema.Array(
  Schema.Struct({
    provider: Schema.String,
    key: Schema.String,
    name: Schema.String,
    refreshed_at: Schema.NullOr(Schema.Finite),
    failures: Schema.Finite,
    last_error: Schema.NullOr(Schema.String),
  }),
)

export interface StatusSource {
  readonly provider: string
  readonly key: string
  readonly name: string
  readonly refreshedAt: number | null
  readonly failures: number
  readonly lastError: string | null
}

/** What the status page shows: counts from the same tables the feeds live in. */
export interface Status {
  readonly now: number
  readonly sources: {
    readonly total: number
    readonly blocked: number
    readonly stale: number
    readonly failing: number
    readonly byProvider: readonly { readonly provider: string; readonly count: number }[]
    /** Sources added in each hour of the last day, oldest first. */
    readonly addedByHour: readonly number[]
  }
  readonly refresh: {
    readonly last: number | null
    readonly lastHour: number
    readonly lastDay: number
    /** Sources refreshed in each two minutes of the last hour, oldest first. */
    readonly byTwoMinutes: readonly number[]
  }
  /** Never refreshed first, then the longest stale; at most a pageful, `sources.stale` has the count. */
  readonly stale: readonly StatusSource[]
  /** Most failures first, at most a pageful; `sources.failing` has the whole count. */
  readonly failing: readonly StatusSource[]
}

/** The engine's D1 store, plus what hosting everyrss.com needs: schedules, takedowns and eviction. */
export function hosting(db: D1Database) {
  const store = Store.d1(db, {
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
    /** Sources whose refresh is due, with how many times in a row they failed. Claims them for
     * `lease` ms, so a run that's still going when the next one starts doesn't refresh them twice. */
    due: Effect.fn("hosting.due")(function* (now: number, limit: number, lease: number) {
      const due = yield* run("claim due sources", () =>
        db
          .prepare(
            `UPDATE sources SET refresh_at = ? WHERE id IN (
              SELECT id FROM sources WHERE blocked = 0 AND refresh_at <= ? ORDER BY refresh_at LIMIT ?
            ) RETURNING id, failures`,
          )
          .bind(now + lease, now, limit)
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
    /** Hands claimed sources a run had no time for back to the next one. */
    release: (ids: readonly string[], now: number) =>
      ids.length === 0
        ? Effect.void
        : run("release unrefreshed sources", () =>
            db.batch(
              ids.map((id) =>
                db.prepare("UPDATE sources SET refresh_at = ? WHERE id = ?").bind(now, id),
              ),
            ),
          ).pipe(Effect.asVoid),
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
    /** Everything the status page shows, in a few queries over the feeds' own tables. */
    status: Effect.fn("hosting.status")(function* (now: number) {
      const [totals] = yield* run("count sources and refreshes", () =>
        db
          .prepare(
            `SELECT count(*) AS total,
              sum(CASE WHEN blocked = 1 THEN 1 ELSE 0 END) AS blocked,
              max(CASE WHEN blocked = 0 THEN refreshed_at END) AS last,
              sum(CASE WHEN blocked = 0 AND refreshed_at >= ? THEN 1 ELSE 0 END) AS hour,
              sum(CASE WHEN blocked = 0 AND refreshed_at >= ? THEN 1 ELSE 0 END) AS day,
              sum(CASE WHEN blocked = 0 AND failures > 0 THEN 1 ELSE 0 END) AS failing,
              sum(CASE WHEN blocked = 0 AND failures = 0 AND (refreshed_at IS NULL OR refreshed_at < ?) THEN 1 ELSE 0 END) AS stale
            FROM sources`,
          )
          .bind(now - hour, now - 24 * hour, now - staleAfter)
          .all(),
      ).pipe(Effect.flatMap(rows(Totals, "status totals")))
      const providers = yield* run("count sources by provider", () =>
        db
          .prepare(
            "SELECT provider, count(*) AS count FROM sources GROUP BY provider ORDER BY count DESC",
          )
          .all(),
      ).pipe(Effect.flatMap(rows(Providers, "provider counts")))
      const refreshes = yield* run("count recent refreshes", () =>
        db
          .prepare(
            `SELECT CAST((? - refreshed_at) / ? AS INTEGER) AS slot, count(*) AS count
            FROM sources
            WHERE blocked = 0 AND refreshed_at > ?
            GROUP BY slot`,
          )
          .bind(now, refreshSlot, now - hour)
          .all(),
      ).pipe(Effect.flatMap(rows(Slots, "refresh counts")))
      const added = yield* run("count new sources", () =>
        db
          .prepare(
            `SELECT CAST((? - created_at) / ? AS INTEGER) AS slot, count(*) AS count
            FROM sources
            WHERE created_at > ?
            GROUP BY slot`,
          )
          .bind(now, addedSlot, now - 24 * hour)
          .all(),
      ).pipe(Effect.flatMap(rows(Slots, "new source counts")))
      // One pageful each, most failures first and never refreshed first: a single capped
      // query would fill up with failing sources and leave the stale list empty.
      const failing = yield* run("list failing sources", () =>
        db
          .prepare(
            `SELECT provider, key, name, refreshed_at, failures, last_error
            FROM sources
            WHERE blocked = 0 AND failures > 0
            ORDER BY failures DESC, refreshed_at
            LIMIT ?`,
          )
          .bind(perPage)
          .all(),
      ).pipe(Effect.flatMap(rows(Troubled, "failing sources")))
      const stale = yield* run("list stale sources", () =>
        db
          .prepare(
            `SELECT provider, key, name, refreshed_at, failures, last_error
            FROM sources
            WHERE blocked = 0 AND failures = 0 AND (refreshed_at IS NULL OR refreshed_at < ?)
            ORDER BY refreshed_at
            LIMIT ?`,
          )
          .bind(now - staleAfter, perPage)
          .all(),
      ).pipe(Effect.flatMap(rows(Troubled, "stale sources")))
      const convert = (row: (typeof failing)[number]): StatusSource => ({
        provider: row.provider,
        key: row.key,
        name: row.name,
        refreshedAt: row.refreshed_at,
        failures: row.failures,
        lastError: row.last_error,
      })
      return {
        now,
        sources: {
          total: totals?.total ?? 0,
          blocked: totals?.blocked ?? 0,
          stale: totals?.stale ?? 0,
          failing: totals?.failing ?? 0,
          byProvider: providers,
          addedByHour: slotted(added, (24 * hour) / addedSlot),
        },
        refresh: {
          last: totals?.last ?? null,
          lastHour: totals?.hour ?? 0,
          lastDay: totals?.day ?? 0,
          byTwoMinutes: slotted(refreshes, hour / refreshSlot),
        },
        stale: stale.map(convert),
        failing: failing.map(convert),
      }
    }),
    /**
     * Remove feeds nobody read since `before`, with their steps' state, and other step results
     * older than that. A live source's state is kept however long it went unchanged, such as a
     * show between seasons, so pacing doesn't start over: it's dated `now` again instead.
     */
    evict: Effect.fn("hosting.evict")(function* (before: number, now: number) {
      const [unread] = yield* run("count unread sources", () =>
        db
          .prepare("SELECT count(*) AS count FROM sources WHERE read_at < ? AND blocked = 0")
          .bind(before)
          .all(),
      ).pipe(Effect.flatMap(rows(Count, "counts")))
      // Only then look through every result for the state of the sources going.
      const states =
        (unread?.count ?? 0) === 0
          ? []
          : [
              db
                .prepare(
                  `DELETE FROM results WHERE ${isState} AND ${stateOf} IN (
                    SELECT id FROM sources WHERE read_at < ? AND blocked = 0
                  )`,
                )
                .bind(before),
            ]
      yield* run("remove unread sources", () =>
        db.batch([
          ...states,
          db.prepare("DELETE FROM sources WHERE read_at < ? AND blocked = 0").bind(before),
          db
            .prepare(
              `UPDATE results SET created_at = ? WHERE created_at < ? AND ${isState}
                AND EXISTS (SELECT 1 FROM sources WHERE id = ${stateOf})`,
            )
            .bind(now, before),
          db.prepare("DELETE FROM results WHERE created_at < ?").bind(before),
        ]),
      )
    }),
  }
}
