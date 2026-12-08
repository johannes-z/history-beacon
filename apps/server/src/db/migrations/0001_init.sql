-- All timestamps are integer milliseconds since the Unix epoch (UTC).

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  name TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  disabled_at INTEGER,
  UNIQUE (issuer, subject)
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('oidc', 'sync_code', 'dev')),
  oidc_auth_time INTEGER,
  label TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE sync_codes (
  user_id INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  code_ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reset_at INTEGER
);

CREATE TABLE devices (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('tracked', 'synced')),
  name TEXT NOT NULL COLLATE NOCASE,
  name_source TEXT NOT NULL CHECK (name_source IN ('auto', 'user')),
  detected_name TEXT,
  platform TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);

CREATE TABLE device_aliases (
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  replaced_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, name)
) WITHOUT ROWID;

CREATE TABLE browser_profiles (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_source TEXT NOT NULL CHECK (name_source IN ('auto', 'user')),
  detected_name TEXT,
  browser TEXT NOT NULL CHECK (browser IN ('chrome', 'edge', 'brave', 'other')),
  browser_version TEXT NOT NULL DEFAULT '',
  -- NULL for the "Other synced devices" placeholder profiles.
  installation_id TEXT UNIQUE,
  sync_interval_ms INTEGER,
  tracking_enabled INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX browser_profiles_device ON browser_profiles (device_id);
CREATE INDEX browser_profiles_user ON browser_profiles (user_id);

CREATE TABLE api_keys (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES browser_profiles (id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL,
  prefix TEXT NOT NULL UNIQUE,
  key_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'ingest' CHECK (scope = 'ingest'),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX api_keys_profile ON api_keys (profile_id);

CREATE TABLE domains (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE hosts (
  id INTEGER PRIMARY KEY,
  hostname TEXT NOT NULL UNIQUE,
  domain_id INTEGER NOT NULL REFERENCES domains (id)
);
CREATE INDEX hosts_domain ON hosts (domain_id);
CREATE TABLE urls (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  host_id INTEGER NOT NULL REFERENCES hosts (id)
);
CREATE INDEX urls_host ON urls (host_id);
CREATE TABLE titles (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE);

-- A page is a (URL, title) pair: the unit of full-text search.
CREATE TABLE pages (
  id INTEGER PRIMARY KEY,
  url_id INTEGER NOT NULL REFERENCES urls (id),
  title_id INTEGER NOT NULL REFERENCES titles (id),
  UNIQUE (url_id, title_id)
);

CREATE VIRTUAL TABLE pages_fts USING fts5 (
  title, url, host,
  content = '',
  contentless_delete = 1,
  tokenize = 'trigram'
);

CREATE TRIGGER pages_fts_insert AFTER INSERT ON pages BEGIN
  INSERT INTO pages_fts (rowid, title, url, host)
  SELECT new.id, t.text, u.url, h.hostname
  FROM urls u JOIN hosts h ON h.id = u.host_id JOIN titles t ON t.id = new.title_id
  WHERE u.id = new.url_id;
END;

CREATE TRIGGER pages_fts_delete AFTER DELETE ON pages BEGIN
  DELETE FROM pages_fts WHERE rowid = old.id;
END;

CREATE TABLE browser_sessions (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES browser_profiles (id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  UNIQUE (profile_id, client_id)
);
CREATE INDEX browser_sessions_profile_start ON browser_sessions (profile_id, started_at);

CREATE TABLE visits (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES browser_profiles (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  page_id INTEGER NOT NULL REFERENCES pages (id),
  url_id INTEGER NOT NULL REFERENCES urls (id),
  host_id INTEGER NOT NULL REFERENCES hosts (id),
  session_id INTEGER REFERENCES browser_sessions (id) ON DELETE SET NULL,
  tab_id INTEGER,
  window_id INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  transition TEXT NOT NULL,
  qualifiers TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('navigation', 'observed', 'import', 'synced')),
  opener_visit_id INTEGER REFERENCES visits (id) ON DELETE SET NULL,
  -- Sums of the visit's intervals; NULL = not measured (import/synced), never 0.
  foreground_ms INTEGER,
  active_ms INTEGER,
  clock_offset_ms INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  UNIQUE (profile_id, client_id)
);
CREATE INDEX visits_user_time ON visits (user_id, started_at DESC, id);
CREATE INDEX visits_user_host_time ON visits (user_id, host_id, started_at);
CREATE INDEX visits_page_time ON visits (page_id, started_at);
CREATE INDEX visits_url_time ON visits (url_id, started_at);
CREATE INDEX visits_profile_time ON visits (profile_id, started_at);
CREATE INDEX visits_open ON visits (profile_id, session_id) WHERE ended_at IS NULL;
CREATE INDEX visits_opener ON visits (opener_visit_id) WHERE opener_visit_id IS NOT NULL;

CREATE TABLE title_snapshots (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL REFERENCES visits (id) ON DELETE CASCADE,
  title_id INTEGER NOT NULL REFERENCES titles (id),
  observed_at INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  UNIQUE (visit_id, client_id)
);

CREATE TABLE activity_intervals (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES browser_profiles (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  visit_id INTEGER REFERENCES visits (id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL CHECK (ended_at >= started_at),
  state TEXT NOT NULL CHECK (state IN ('active', 'idle', 'locked', 'unfocused')),
  UNIQUE (profile_id, client_id)
);
CREATE INDEX activity_intervals_user_time ON activity_intervals (user_id, started_at);
CREATE INDEX activity_intervals_profile_time ON activity_intervals (profile_id, started_at);
CREATE INDEX activity_intervals_visit ON activity_intervals (visit_id);

CREATE TABLE gaps (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES browser_profiles (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  cause TEXT NOT NULL,
  UNIQUE (profile_id, client_id)
);
CREATE INDEX gaps_user_time ON gaps (user_id, started_at);

CREATE TABLE synced_devices (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  sync_name TEXT NOT NULL,
  display_name TEXT,
  browser TEXT NOT NULL,
  last_modified INTEGER NOT NULL,
  reported_by_profile_id INTEGER REFERENCES browser_profiles (id) ON DELETE SET NULL,
  reported_at INTEGER NOT NULL,
  linked_device_id INTEGER REFERENCES devices (id) ON DELETE SET NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, sync_name)
);

CREATE TABLE synced_tabs (
  synced_device_id INTEGER NOT NULL REFERENCES synced_devices (id) ON DELETE CASCADE,
  window_index INTEGER NOT NULL,
  position INTEGER NOT NULL,
  page_id INTEGER NOT NULL REFERENCES pages (id),
  PRIMARY KEY (synced_device_id, window_index, position)
) WITHOUT ROWID;

-- Stops re-delivered queued events from resurrecting deleted visits.
CREATE TABLE tombstones (
  profile_id INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, client_id)
) WITHOUT ROWID;

-- Range/domain purges; events timed inside a range and created before the purge are dropped.
CREATE TABLE purges (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  from_at INTEGER NOT NULL,
  to_at INTEGER NOT NULL,
  domain_id INTEGER REFERENCES domains (id),
  deleted_at INTEGER NOT NULL
);
CREATE INDEX purges_user ON purges (user_id);

CREATE TABLE preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  json TEXT NOT NULL
);

CREATE TABLE exclusion_rules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- NULL = global rule for every browser profile of the user.
  profile_id INTEGER REFERENCES browser_profiles (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('host', 'suffix', 'pattern')),
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX exclusion_rules_unique ON exclusion_rules (user_id, ifnull(profile_id, 0), kind, value);

CREATE TABLE query_param_rules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  domain TEXT,
  param TEXT NOT NULL
);
CREATE UNIQUE INDEX query_param_rules_unique ON query_param_rules (user_id, ifnull(domain, ''), param);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL,
  UNIQUE (user_id, name)
);

CREATE TABLE category_rules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('domain', 'suffix', 'pattern')),
  value TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX category_rules_user ON category_rules (user_id);

CREATE TABLE domain_categories (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  domain_id INTEGER NOT NULL REFERENCES domains (id),
  category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('manual', 'rule')),
  PRIMARY KEY (user_id, domain_id)
) WITHOUT ROWID;
CREATE INDEX domain_categories_category ON domain_categories (category_id);

CREATE TABLE ingest_batches (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES browser_profiles (id) ON DELETE CASCADE,
  received_at INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  clock_offset_ms INTEGER NOT NULL,
  accepted INTEGER NOT NULL,
  duplicate INTEGER NOT NULL,
  rejected INTEGER NOT NULL,
  deferred INTEGER NOT NULL,
  first_error TEXT
);
CREATE INDEX ingest_batches_profile ON ingest_batches (profile_id, received_at);
