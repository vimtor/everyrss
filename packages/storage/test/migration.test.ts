import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"

const schema = await Bun.file(new URL("../migrations/0001_schema.sql", import.meta.url)).text()
const removeReadTokens = await Bun.file(
  new URL("../migrations/0002_remove_read_tokens.sql", import.meta.url),
).text()
const itemDuration = await Bun.file(
  new URL("../migrations/0003_item_duration.sql", import.meta.url),
).text()
const sourceSql =
  "INSERT INTO sources (id, provider, upstream_key, url, name, created_at, updated_at) VALUES (?, ?, ?, 'https://example.com', 'Example', 1, 1)"
const itemSql =
  "INSERT INTO items (id, source_id, upstream_key, url, title, description, author, published_at, updated_at, image, metadata) VALUES (?, ?, ?, 'https://example.com/item', 'Item', 'Text', 'Author', 1, 1, ?, ?)"

test("schema deduplicates canonical sources and cascades item deletion", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.run(sourceSql, ["one", "youtube", "channel"])
  expect(() => database.run(sourceSql, ["duplicate", "youtube", "channel"])).toThrow()
  database.run(sourceSql, ["two", "articles", "channel"])
  database.run(itemSql, ["first", "one", "youtube:video", null, "{}"])
  expect(() => database.run(itemSql, ["duplicate", "one", "youtube:video", null, "{}"])).toThrow()
  expect(() => database.run(itemSql, ["orphan", "missing", "youtube:video", null, "{}"])).toThrow()
  database.run("DELETE FROM sources WHERE id = 'one'")
  expect(database.query("SELECT * FROM items").all()).toEqual([])
  expect(database.query("SELECT id FROM sources").all()).toEqual([{ id: "two" }])
})

test("items preserve supplied string IDs on upsert and store JSON objects", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.run(sourceSql, ["one", "articles", "publication"])
  const image = '{"url":"https://example.com/image","width":640,"height":480}'
  database.run(itemSql, ["first", "one", "article:first", image, '{"language":"en"}'])
  database.run(itemSql, ["second", "one", "article:second", null, "{}"])
  database.run(`${itemSql} ON CONFLICT(source_id, upstream_key) DO UPDATE SET title = 'Updated'`, [
    "candidate",
    "one",
    "article:first",
    null,
    "{}",
  ])
  expect(database.query("SELECT id, upstream_key, title FROM items ORDER BY id").all()).toEqual([
    { id: "first", upstream_key: "article:first", title: "Updated" },
    { id: "second", upstream_key: "article:second", title: "Item" },
  ])
  expect(database.query("SELECT image, metadata FROM items WHERE id = 'first'").get()).toEqual({
    image,
    metadata: '{"language":"en"}',
  })
  expect(() => database.run(itemSql, ["badImage", "one", "bad-image", "[]", "{}"])).toThrow()
  expect(() => database.run(itemSql, ["badMetadata", "one", "bad-metadata", null, "[]"])).toThrow()
  expect(() => database.run(itemSql, ["first", "one", "article:third", null, "{}"])).toThrow()
  expect(() => database.run(itemSql, [null, "one", "article:third", null, "{}"])).toThrow()
})

test("cache leases exclude active owners and fence superseded publication", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  const claim =
    database.prepare(`INSERT INTO cache_entries (cache_key, owner, lease_until) VALUES ('key', ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET owner = excluded.owner, lease_until = excluded.lease_until WHERE lease_until <= ?`)
  expect(claim.run("first", 100, 0).changes).toBe(1)
  expect(claim.run("second", 200, 50).changes).toBe(0)
  expect(claim.run("second", 200, 101).changes).toBe(1)
  const publish = database.prepare(
    "UPDATE cache_entries SET value = ? WHERE cache_key = 'key' AND owner = ? AND lease_until > ?",
  )
  expect(publish.run("old", "first", 102).changes).toBe(0)
  expect(publish.run("new", "second", 102).changes).toBe(1)
})

test("authentication cleanup removes legacy grants and preserves the source catalog", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.run(sourceSql, ["one", "articles", "publication"])
  database.exec(
    "CREATE TABLE read_tokens (id TEXT PRIMARY KEY, feed_id TEXT, digest TEXT, created_at REAL)",
  )
  database.exec("INSERT INTO read_tokens VALUES ('old', 'one', 'digest', 1)")
  database.exec(removeReadTokens)
  database.exec(removeReadTokens)
  expect(database.query("SELECT name FROM sqlite_master WHERE name = 'read_tokens'").all()).toEqual(
    [],
  )
  expect(database.query("SELECT id FROM sources").all()).toEqual([{ id: "one" }])
})

test("duration migration preserves IDs and backfills only valid Spotify durations", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.run(sourceSql, ["spotify", "spotify", "show"])
  database.run(sourceSql, ["youtube", "youtube", "channel"])
  for (const [id, value] of Object.entries({
    valid: 120_000,
    zero: 0,
    negative: -1,
    fractional: 1.5,
    text: "1000",
    missing: null,
    large: 9007199254740992,
  })) {
    database.run(itemSql, [
      id,
      "spotify",
      id,
      null,
      JSON.stringify({ spotify: { durationMs: value } }),
    ])
  }
  database.run(itemSql, ["other", "youtube", "other", null, '{"spotify":{"durationMs":1000}}'])
  database.exec(removeReadTokens)
  database.exec(itemDuration)
  expect(database.query("SELECT id, duration FROM items ORDER BY id").all()).toEqual([
    { id: "fractional", duration: null },
    { id: "large", duration: null },
    { id: "missing", duration: null },
    { id: "negative", duration: null },
    { id: "other", duration: null },
    { id: "text", duration: null },
    { id: "valid", duration: 120_000 },
    { id: "zero", duration: 0 },
  ])
  expect(
    database
      .query(
        "SELECT json_extract(metadata, '$.spotify.durationMs') AS value FROM items WHERE id = 'valid'",
      )
      .get(),
  ).toEqual({ value: 120_000 })
})

test("duration accepts nullable safe integer milliseconds on a fresh database", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.exec(removeReadTokens)
  database.exec(itemDuration)
  database.run(sourceSql, ["one", "youtube", "channel"])
  database.run(itemSql, ["first", "one", "video", null, "{}"])
  expect(database.query("SELECT duration FROM items").get()).toEqual({ duration: null })
  for (const value of [0, 1000, 9007199254740991, null]) {
    database.run("UPDATE items SET duration = ?", [value])
    expect(database.query("SELECT duration FROM items").get()).toEqual({ duration: value })
  }
  for (const value of [-1, 0.5, 9007199254740992, "invalid"]) {
    expect(() => database.run("UPDATE items SET duration = ?", [value])).toThrow()
  }
})
