CREATE TABLE public.schema_migrations (
  name text PRIMARY KEY, checksum text NOT NULL, catalog_hash text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.system_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  recovery_mode boolean NOT NULL DEFAULT true, reason text,
  restore_epoch bigint NOT NULL DEFAULT 0, auth_epoch bigint NOT NULL DEFAULT 0,
  instance_epoch bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.system_state DEFAULT VALUES;

CREATE TABLE public.instance_leases (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  host_id text NOT NULL, restore_epoch bigint NOT NULL, instance_epoch bigint NOT NULL,
  acquired_at timestamptz NOT NULL DEFAULT now(), heartbeat_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.sessions (
  session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
  github_repo_id bigint NOT NULL, repo_full_name text NOT NULL, base_branch text NOT NULL,
  created_by_user_id bigint NOT NULL, github_login text, display_name text,
  status text NOT NULL DEFAULT 'active', generation bigint NOT NULL DEFAULT 0,
  next_seq bigint NOT NULL DEFAULT 1, autonomy_consumed integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.session_turns (
  session_id uuid REFERENCES public.sessions, generation bigint NOT NULL, instance_epoch bigint NOT NULL,
  actor_user_id bigint NOT NULL, delivery_key text UNIQUE,
  tainted boolean NOT NULL DEFAULT false, finalized_at timestamptz,
  PRIMARY KEY (session_id, generation)
);
CREATE TABLE public.session_events (
  session_id uuid REFERENCES public.sessions, seq bigint CHECK (seq > 0), generation bigint NOT NULL,
  event_type text NOT NULL, actor_user_id bigint, redacted_text text NOT NULL,
  source_repo_ids bigint[] NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (session_id, seq)
);
CREATE TABLE public.searchable_messages (
  message_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL, seq bigint NOT NULL,
  generation bigint NOT NULL, github_repo_id bigint NOT NULL, source_repo_ids bigint[] NOT NULL,
  actor_user_id bigint, content text NOT NULL, content_hash text NOT NULL,
  embedding_profile text, embedding_actor_user_id bigint, embedding public.vector(1024),
  embedding_state text NOT NULL DEFAULT 'pending'
    CHECK (embedding_state IN ('pending','embedded','skipped_unattributed','failed')),
  embedding_error text, claimed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id,seq) REFERENCES public.session_events, UNIQUE (session_id,seq),
  CHECK ((embedding_state='embedded') = (embedding IS NOT NULL)),
  CHECK (embedding IS NULL OR (nullif(embedding_profile,'') IS NOT NULL
    AND embedding_actor_user_id IS NOT NULL AND public.vector_norm(embedding)>0))
);
CREATE INDEX messages_profile ON public.searchable_messages(embedding_profile,embedding_state);
CREATE INDEX messages_lexical ON public.searchable_messages USING gin(to_tsvector('simple',content));

CREATE TABLE public.memories (
  memory_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), github_repo_id bigint,
  session_id uuid REFERENCES public.sessions, generation bigint, title text NOT NULL, content text NOT NULL,
  content_hash text NOT NULL, approval_digest text NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','approved','archived','remediated')),
  created_by_user_id bigint, approved_by_user_id bigint, source text NOT NULL DEFAULT 'human_ui',
  embedding_profile text, embedding_actor_user_id bigint, embedding public.vector(1024),
  embedding_state text NOT NULL DEFAULT 'skipped_unattributed'
    CHECK (embedding_state IN ('pending','embedded','skipped_unattributed','failed')),
  embedding_error text, claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((embedding_state='embedded') = (embedding IS NOT NULL)),
  CHECK (embedding IS NULL OR (status='approved' AND nullif(embedding_profile,'') IS NOT NULL
    AND embedding_actor_user_id IS NOT NULL AND public.vector_norm(embedding)>0))
);
CREATE INDEX memories_profile ON public.memories(embedding_profile,embedding_state);
CREATE INDEX memories_lexical ON public.memories USING gin(to_tsvector('simple',title || ' ' || content));
CREATE TABLE public.memory_revisions (
  revision_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), memory_id uuid NOT NULL REFERENCES public.memories,
  version integer NOT NULL, title text NOT NULL, content text NOT NULL, status text NOT NULL,
  github_repo_id bigint, actor_user_id bigint, source text NOT NULL, reason text,
  session_id uuid REFERENCES public.sessions, generation bigint, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (memory_id,version)
);
CREATE TABLE public.audit_log (
  audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id bigint, action text NOT NULL,
  session_id uuid, generation bigint, target_type text, target_id text, details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION public.reject_history_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Append-only history' USING ERRCODE='42501';
END $$;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_history_change();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.memory_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_history_change();

CREATE TABLE public.user_credentials (
  github_user_id bigint NOT NULL, credential_kind text NOT NULL, key_version integer NOT NULL,
  ciphertext bytea NOT NULL, nonce bytea NOT NULL CHECK (octet_length(nonce)=12),
  auth_tag bytea NOT NULL CHECK (octet_length(auth_tag)=16), revision bigint NOT NULL DEFAULT 1,
  expires_at timestamptz, reauth_required boolean NOT NULL DEFAULT false,
  embedding_quarantined_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (github_user_id,credential_kind)
);
CREATE TABLE public.oauth_states (
  state_hash text PRIMARY KEY, cookie_hash text NOT NULL, requested_origin text NOT NULL,
  expires_at timestamptz NOT NULL, consumed_at timestamptz
);
CREATE TABLE public.browser_sessions (
  browser_session_id text PRIMARY KEY, github_user_id bigint NOT NULL, github_login text NOT NULL,
  cookie_hash text NOT NULL UNIQUE, csrf_hash text NOT NULL, auth_epoch bigint NOT NULL,
  expires_at timestamptz NOT NULL, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.broker_operations (
  op_id text PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions,
  generation bigint NOT NULL, actor_user_id bigint NOT NULL, op_type text NOT NULL,
  state text NOT NULL, idempotency_key text NOT NULL UNIQUE, payload jsonb NOT NULL,
  result jsonb, error_code text, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.review_runs (
  manifest_id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions,
  generation bigint NOT NULL, manifest jsonb NOT NULL, attestations jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.publish_operations (
  op_id text PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions, generation bigint NOT NULL,
  actor_user_id bigint NOT NULL, status text NOT NULL, manifest_id uuid REFERENCES public.review_runs,
  target_branch text NOT NULL, base_sha text NOT NULL, expected_feature_sha text, override_reason text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.pr_watches (
  watch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL REFERENCES public.sessions,
  github_repo_id bigint NOT NULL, repo_full_name text NOT NULL, pr_number integer NOT NULL,
  mode text NOT NULL DEFAULT 'notify_only', actor_user_id bigint NOT NULL, next_poll_at timestamptz NOT NULL,
  max_causal_autonomy_budget integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id,github_repo_id,pr_number)
);
CREATE TABLE public.pr_observations (
  observation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), watch_id uuid NOT NULL REFERENCES public.pr_watches,
  session_id uuid NOT NULL REFERENCES public.sessions, readiness_state text NOT NULL,
  head_sha text NOT NULL, summary text NOT NULL, observed_at timestamptz NOT NULL
);
CREATE TABLE public.pending_session_deliveries (
  delivery_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_key text NOT NULL UNIQUE,
  session_id uuid NOT NULL REFERENCES public.sessions, watch_id uuid REFERENCES public.pr_watches,
  actor_user_id bigint NOT NULL, kind text NOT NULL, payload jsonb NOT NULL, status text NOT NULL,
  attempts integer NOT NULL DEFAULT 0, next_retry_at timestamptz NOT NULL, last_error text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.wake_timers (
  timer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL REFERENCES public.sessions,
  actor_user_id bigint NOT NULL, run_at timestamptz NOT NULL, reason text NOT NULL,
  fired_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.github_http_cache (
  cache_key text PRIMARY KEY, actor_user_id bigint NOT NULL, etag text NOT NULL,
  payload_json jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.schema_migrations TO archon_app;
GRANT INSERT ON public.audit_log TO archon_app;
GRANT SELECT, INSERT ON public.session_events, public.memory_revisions, public.pr_observations TO archon_app;
GRANT SELECT, UPDATE ON public.system_state TO archon_app;
GRANT SELECT, INSERT, UPDATE ON public.instance_leases, public.sessions, public.session_turns,
  public.searchable_messages, public.memories, public.user_credentials, public.oauth_states,
  public.browser_sessions, public.broker_operations, public.review_runs, public.publish_operations,
  public.pr_watches, public.pending_session_deliveries, public.wake_timers, public.github_http_cache TO archon_app;
