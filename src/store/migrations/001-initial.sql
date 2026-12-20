-- 001: sessions, their messages and sign-in token hashes (C-05, C-08).
-- Applied migrations are never edited (A-15); change the schema in a new numbered file.

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  state text NOT NULL CHECK (state IN ('idle', 'running', 'failed')),
  partial_text text,
  sdk_session_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX sessions_updated_at ON sessions (updated_at);

CREATE TABLE messages (
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 0),
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'notice')),
  text text NOT NULL,
  notice_kind text CHECK (notice_kind IS NULL OR role = 'notice'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE access_tokens (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL
);

CREATE INDEX access_tokens_expires_at ON access_tokens (expires_at);
