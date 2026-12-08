-- One icon per user and host: pages of a site share it, and it is far smaller than one per visit.
-- Per user, because the icon URL is reported by that user's browsers.
CREATE TABLE host_icons (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  host_id INTEGER NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, host_id)
) WITHOUT ROWID;
