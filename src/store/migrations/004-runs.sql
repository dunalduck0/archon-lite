-- 004: durable runs, their messages and the session's event sequence (C-05, C-08, v0.6).
-- Additive only: a run is one accepted prompt, bound for life to its session, author, repository,
-- request ID and content hash (A-25, A-30); its epoch only grows and fences older executions'
-- saves (A-31). Messages may name their run (questions and answers must). sessions.state stays,
-- written from the runs. Existing rows have no runs and stay valid.
-- Applied migrations are never edited (A-15); change the schema in a new numbered file.

CREATE TABLE runs (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 0),
  author_github_id bigint NOT NULL CHECK (author_github_id > 0),
  repository text CHECK (repository <> ''),
  request_id text NOT NULL CHECK (request_id ~ '^[!-~]{1,128}$'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  prompt text NOT NULL,
  state text NOT NULL CHECK (state IN ('queued', 'running', 'waiting', 'stopped', 'blocked', 'finished')),
  outcome text CHECK (outcome ~ '^[a-z][a-z-]{0,39}$'),
  blocked_reason text CHECK (blocked_reason IN ('context-lost', 'no-progress')),
  epoch integer NOT NULL CHECK (epoch >= 0),
  recoveries integer NOT NULL CHECK (recoveries >= 0),
  question text,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT runs_session_seq UNIQUE (session_id, seq),
  CONSTRAINT runs_author_request UNIQUE (author_github_id, request_id),
  CONSTRAINT runs_session_id UNIQUE (session_id, id),
  CONSTRAINT runs_outcome CHECK ((state = 'finished') = (outcome IS NOT NULL)),
  CONSTRAINT runs_blocked_reason CHECK ((state = 'blocked') = (blocked_reason IS NOT NULL)),
  CONSTRAINT runs_waiting_question CHECK (state <> 'waiting' OR question IS NOT NULL)
);

ALTER TABLE sessions ADD COLUMN event_seq integer NOT NULL DEFAULT 0 CHECK (event_seq >= 0);

ALTER TABLE messages DROP CONSTRAINT messages_role_check;

ALTER TABLE messages
  ADD COLUMN run_id uuid,
  ADD CONSTRAINT messages_run FOREIGN KEY (session_id, run_id) REFERENCES runs (session_id, id),
  ADD CONSTRAINT messages_role_check CHECK (role IN ('user', 'assistant', 'notice', 'tool', 'question', 'answer')),
  ADD CONSTRAINT messages_question_run CHECK (role NOT IN ('question', 'answer') OR run_id IS NOT NULL);
