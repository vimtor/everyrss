CREATE TABLE sources (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  key TEXT NOT NULL,
  url TEXT NOT NULL,
  name TEXT NOT NULL,
  image TEXT,
  items TEXT NOT NULL,
  feed TEXT,
  refreshed_at REAL,
  created_at REAL NOT NULL,
  -- Hosting: refresh schedule, removal of unread feeds and takedowns.
  refresh_at REAL NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  read_at REAL NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sources_due ON sources(refresh_at) WHERE blocked = 0;
CREATE INDEX sources_read ON sources(read_at);

CREATE TABLE aliases (
  alias TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE
);
CREATE INDEX aliases_source ON aliases(source_id);

-- Saved results of expensive steps, per step version and item.
CREATE TABLE results (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  created_at REAL NOT NULL
);
CREATE INDEX results_age ON results(created_at);
