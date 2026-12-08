-- A synced visit is one visit per user, URL and visit time, however many browsers reported it.
-- Existing copies are merged into the earliest row; their title snapshots move along.
CREATE TEMP TABLE synced_copies AS
  SELECT v.id, k.keep_id FROM visits v
  JOIN (
    SELECT user_id, url_id, started_at, min(id) AS keep_id FROM visits
    WHERE source = 'synced' GROUP BY user_id, url_id, started_at HAVING count(*) > 1
  ) k ON k.user_id = v.user_id AND k.url_id = v.url_id AND k.started_at = v.started_at
  WHERE v.source = 'synced' AND v.id != k.keep_id;

UPDATE OR IGNORE title_snapshots
  SET visit_id = (SELECT keep_id FROM synced_copies WHERE synced_copies.id = title_snapshots.visit_id)
  WHERE visit_id IN (SELECT id FROM synced_copies);

DELETE FROM visits WHERE id IN (SELECT id FROM synced_copies);
DROP TABLE synced_copies;

CREATE UNIQUE INDEX visits_synced_key ON visits (user_id, url_id, started_at) WHERE source = 'synced';
