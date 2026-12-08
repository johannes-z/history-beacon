-- A foreign key's referencing column needs an index: without one, every deleted title or browser session scans the child table.
CREATE INDEX IF NOT EXISTS pages_title ON pages (title_id);
CREATE INDEX IF NOT EXISTS title_snapshots_title ON title_snapshots (title_id);
CREATE INDEX IF NOT EXISTS visits_session ON visits (session_id) WHERE session_id IS NOT NULL;

-- Host first, so a lookup by user alone uses visits_user_time, whose order matches the table's, not this index's scattered one.
DROP INDEX IF EXISTS visits_user_host_time;
CREATE INDEX IF NOT EXISTS visits_host_user_time ON visits (host_id, user_id, started_at);

-- Covers the interval aggregates, so they read the index alone.
DROP INDEX IF EXISTS activity_intervals_user_time;
CREATE INDEX activity_intervals_user_time ON activity_intervals (user_id, started_at, ended_at, state, profile_id, visit_id);
