CREATE TABLE IF NOT EXISTS sync_vaults (
  id TEXT PRIMARY KEY,
  recover_hash TEXT NOT NULL,
  head INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_devices (
  token_hash TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES sync_vaults(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS sync_devices_vault ON sync_devices(vault_id);
CREATE TABLE IF NOT EXISTS sync_revisions (
  vault_id TEXT NOT NULL REFERENCES sync_vaults(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  box TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, version)
);
CREATE TRIGGER IF NOT EXISTS sync_advance_head AFTER INSERT ON sync_revisions BEGIN
  UPDATE sync_vaults SET head = NEW.version WHERE id = NEW.vault_id;
  DELETE FROM sync_revisions WHERE vault_id = NEW.vault_id AND version < NEW.version
    AND (version < NEW.version - 10 OR created_at < NEW.created_at - 2592000000);
END;
CREATE TABLE IF NOT EXISTS sync_invites (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES sync_vaults(id) ON DELETE CASCADE,
  issuer TEXT NOT NULL REFERENCES sync_devices(token_hash) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  box TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_by TEXT
);
CREATE INDEX IF NOT EXISTS sync_invites_expiry ON sync_invites(expires_at);
CREATE TABLE IF NOT EXISTS sync_email (
  vault_id TEXT PRIMARY KEY REFERENCES sync_vaults(id) ON DELETE CASCADE,
  lookup_hash TEXT UNIQUE NOT NULL,
  masked_email TEXT NOT NULL,
  generation TEXT NOT NULL,
  wrapped TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK(purpose IN ('enroll', 'recover')),
  vault_id TEXT REFERENCES sync_vaults(id) ON DELETE CASCADE,
  email_hash TEXT NOT NULL,
  masked_email TEXT NOT NULL,
  generation TEXT NOT NULL,
  issued_by TEXT,
  browser_hash TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_by TEXT
);
CREATE INDEX IF NOT EXISTS sync_challenges_expiry ON sync_challenges(expires_at);
CREATE TABLE IF NOT EXISTS sync_limits (
  bucket TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_limits_expiry ON sync_limits(expires_at);
