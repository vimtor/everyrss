ALTER TABLE items ADD COLUMN duration INTEGER
  CHECK (duration IS NULL OR (typeof(duration) = 'integer' AND duration BETWEEN 0 AND 9007199254740991));

UPDATE items SET duration = json_extract(metadata, '$.spotify.durationMs')
WHERE source_id IN (SELECT id FROM sources WHERE provider = 'spotify')
  AND json_type(metadata, '$.spotify.durationMs') = 'integer'
  AND json_extract(metadata, '$.spotify.durationMs') BETWEEN 0 AND 9007199254740991;
