-- Consecutive synced visits of one URL within one minute are one history entry; the earliest stays.
-- The others are tombstoned so a re-send can't return them.
CREATE TEMP TABLE synced_repeats AS
  SELECT id, profile_id, client_id FROM (
    SELECT id, profile_id, client_id, url_id, started_at / 60000 AS minute,
      lag(url_id) OVER w AS prev_url_id, lag(started_at / 60000) OVER w AS prev_minute
    FROM visits WHERE source = 'synced'
    WINDOW w AS (PARTITION BY user_id ORDER BY started_at, id)
  ) WHERE url_id = prev_url_id AND minute = prev_minute;

INSERT OR IGNORE INTO tombstones (profile_id, client_id, deleted_at)
  SELECT profile_id, client_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM synced_repeats;

DELETE FROM visits WHERE id IN (SELECT id FROM synced_repeats);
DROP TABLE synced_repeats;
