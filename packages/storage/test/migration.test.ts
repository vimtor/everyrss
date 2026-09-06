import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"

const schema = await Bun.file(new URL("../migrations/0001_schema.sql", import.meta.url)).text()
const sourceSql =
  "INSERT INTO sources (id, provider, upstream_key, url, name, created_at, updated_at) VALUES (?, ?, ?, 'https://example.com', 'Example', 1, 1)"
const itemSql =
  "INSERT INTO items (source_id, upstream_key, url, title, description, author, published_at, updated_at, image, metadata) VALUES (?, ?, 'https://example.com/item', 'Item', 'Text', 'Author', 1, 1, ?, ?)"

test("schema deduplicates canonical sources and cascades item deletion", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.run(sourceSql, ["one", "youtube", "channel"])
  expect(() => database.run(sourceSql, ["duplicate", "youtube", "channel"])).toThrow()
  database.run(sourceSql, ["two", "articles", "channel"])
  database.run(itemSql, ["one", "youtube:video", null, "{}"])
  expect(() => database.run(itemSql, ["one", "youtube:video", null, "{}"])).toThrow()
  expect(() => database.run(itemSql, ["missing", "youtube:video", null, "{}"])).toThrow()
  database.run("DELETE FROM sources WHERE id = 'one'")
  expect(database.query("SELECT * FROM items").all()).toEqual([])
  expect(database.query("SELECT id FROM sources").all()).toEqual([{ id: "two" }])
})

test("items generate local IDs, preserve them on upsert, and store JSON objects", () => {
  using database = new Database(":memory:")
  database.exec(schema)
  database.run(sourceSql, ["one", "articles", "publication"])
  const image = '{"url":"https://example.com/image","width":640,"height":480}'
  database.run(itemSql, ["one", "article:first", image, '{"language":"en"}'])
  database.run(itemSql, ["one", "article:second", null, "{}"])
  database.run(`${itemSql} ON CONFLICT(source_id, upstream_key) DO UPDATE SET title = 'Updated'`, [
    "one",
    "article:first",
    null,
    "{}",
  ])
  expect(database.query("SELECT id, upstream_key, title FROM items ORDER BY id").all()).toEqual([
    { id: 1, upstream_key: "article:first", title: "Updated" },
    { id: 2, upstream_key: "article:second", title: "Item" },
  ])
  expect(database.query("SELECT image, metadata FROM items WHERE id = 1").get()).toEqual({
    image,
    metadata: '{"language":"en"}',
  })
  expect(() => database.run(itemSql, ["one", "bad-image", "[]", "{}"])).toThrow()
  expect(() => database.run(itemSql, ["one", "bad-metadata", null, "[]"])).toThrow()
  database.run("DELETE FROM items WHERE id = 2")
  const inserted = database.run(itemSql, ["one", "article:third", null, "{}"])
  expect(Number(inserted.lastInsertRowid)).toBeGreaterThan(2)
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
