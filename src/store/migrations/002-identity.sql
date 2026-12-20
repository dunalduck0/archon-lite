-- 002: GitHub users, browser sessions and session authors (C-05, C-08, v0.4).
-- The runner sets archon.owner_github_id for this transaction; every existing session gets the
-- owner as its author. v0.3's access tokens are dropped: those browsers sign in again.
-- Applied migrations are never edited (A-15); change the schema in a new numbered file.

CREATE TABLE users (
  github_id bigint PRIMARY KEY CHECK (github_id > 0),
  login text NOT NULL,
  avatar_url text NOT NULL,
  sealed_token text NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE browser_sessions (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  github_id bigint NOT NULL REFERENCES users (github_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX browser_sessions_expires_at ON browser_sessions (expires_at);

DROP TABLE access_tokens;

ALTER TABLE sessions ADD COLUMN author_github_id bigint CHECK (author_github_id > 0);
UPDATE sessions SET author_github_id = current_setting('archon.owner_github_id')::bigint WHERE author_github_id IS NULL;
ALTER TABLE sessions ALTER COLUMN author_github_id SET NOT NULL;
