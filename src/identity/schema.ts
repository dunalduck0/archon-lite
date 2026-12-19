import type { Pool } from 'pg';

export const IDENTITY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS identity_roster_config (
  singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
  max_members INTEGER NOT NULL DEFAULT 2 CHECK (max_members >= 2 AND max_members <= 10),
  owner_approval_ref TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT identity_roster_cap_approval_required
    CHECK (max_members = 2 OR (owner_approval_ref IS NOT NULL AND length(trim(owner_approval_ref)) > 0))
);

INSERT INTO identity_roster_config (singleton_id, max_members, owner_approval_ref)
VALUES (1, 2, NULL)
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS identity_roster_members (
  github_account_id BIGINT PRIMARY KEY CHECK (github_account_id > 0),
  github_login TEXT NOT NULL,
  admitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  admitted_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_user_credentials (
  github_account_id BIGINT PRIMARY KEY REFERENCES identity_roster_members(github_account_id),
  encrypted_token TEXT NOT NULL,
  token_scope TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS identity_browser_sessions (
  session_id_hash TEXT PRIMARY KEY,
  github_account_id BIGINT NOT NULL CHECK (github_account_id > 0),
  github_login TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_identity_browser_sessions_expires
  ON identity_browser_sessions (expires_at);

CREATE TABLE IF NOT EXISTS identity_oauth_states (
  state_hash TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
`;

export async function ensureIdentitySchema(pool: Pool): Promise<void> {
  await pool.query(IDENTITY_SCHEMA_SQL);
}
