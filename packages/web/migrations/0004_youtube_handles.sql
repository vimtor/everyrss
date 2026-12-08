-- YouTube handles lost their @ in feed paths. Old paths keep their aliases; this adds the new ones,
-- so neither form looks the channel up again.
INSERT OR IGNORE INTO aliases (alias, source_id)
SELECT 'youtube:' || substr(alias, 10), source_id FROM aliases WHERE alias LIKE 'youtube:@%';
