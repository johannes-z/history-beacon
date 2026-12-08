-- Settings of the whole server, changed by admins: exactly one row.
CREATE TABLE server_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- NULL keeps history forever.
  retention_days INTEGER CHECK (retention_days > 0),
  retention_ran_at INTEGER,
  retention_deleted INTEGER
);
INSERT INTO server_settings (id) VALUES (1);
