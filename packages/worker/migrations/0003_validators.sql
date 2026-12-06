-- Cache validators such as ETags, for conditional requests upstream.
ALTER TABLE sources ADD COLUMN validators TEXT NOT NULL DEFAULT '{}';
