PRAGMA foreign_keys = ON;

CREATE TABLE sources (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  upstream_key TEXT NOT NULL,
  url TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  UNIQUE (provider, upstream_key)
);

CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  upstream_key TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  author TEXT NOT NULL,
  published_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  image TEXT CHECK (image IS NULL OR (json_valid(image) AND json_type(image) = 'object')),
  metadata TEXT NOT NULL CHECK (json_valid(metadata) AND json_type(metadata) = 'object'),
  UNIQUE (source_id, upstream_key)
);
CREATE INDEX items_by_publication ON items(source_id, published_at DESC, upstream_key);

CREATE TABLE cache_entries (
  cache_key TEXT PRIMARY KEY NOT NULL,
  value TEXT,
  fresh_until REAL NOT NULL DEFAULT 0,
  updated_at REAL NOT NULL DEFAULT 0,
  owner TEXT,
  lease_until REAL NOT NULL DEFAULT 0
);
CREATE INDEX cache_expiration ON cache_entries(updated_at);

CREATE TABLE backend_cooldowns (
  backend_key TEXT PRIMARY KEY NOT NULL,
  retry_at REAL NOT NULL
);

CREATE TABLE read_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  feed_id TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  created_at REAL NOT NULL
);
