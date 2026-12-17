SET LOCAL ROLE archon_owner;
SET LOCAL search_path = pg_catalog, public, pg_temp;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version integer PRIMARY KEY, checksum text NOT NULL, definitions_checksum text NOT NULL
);
CREATE TABLE IF NOT EXISTS public.system_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  recovery_mode boolean NOT NULL DEFAULT false, reason text,
  restore_epoch bigint NOT NULL DEFAULT 0, auth_epoch bigint NOT NULL DEFAULT 0,
  instance_epoch bigint NOT NULL DEFAULT 0, embedding_profile text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.system_state DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS public.instance_leases (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  host_id text NOT NULL, restore_epoch bigint NOT NULL, instance_epoch bigint NOT NULL,
  backend_pid integer NOT NULL
);
CREATE TABLE IF NOT EXISTS public.sessions (
  session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
  github_repo_id bigint NOT NULL CHECK (github_repo_id > 0), repo_full_name text NOT NULL,
  github_login text, display_name text, status text NOT NULL DEFAULT 'active', base_branch text NOT NULL,
  created_by_user_id bigint NOT NULL CHECK (created_by_user_id > 0), holder_user_id bigint,
  generation bigint NOT NULL DEFAULT 0, last_seq bigint NOT NULL DEFAULT 0,
  consumed integer NOT NULL DEFAULT 0 CHECK (consumed >= 0), budget_limit integer CHECK (budget_limit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, github_repo_id)
);
CREATE INDEX IF NOT EXISTS sessions_repo ON public.sessions(github_repo_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS sessions_actor ON public.sessions(lower(github_login), status, created_at);
CREATE TABLE IF NOT EXISTS public.session_events (
  session_id uuid NOT NULL REFERENCES public.sessions, seq bigint NOT NULL, event_type text NOT NULL,
  generation bigint NOT NULL CHECK (generation>=0),
  actor_user_id bigint, redacted_text text NOT NULL, source_repo_ids bigint[] NOT NULL,
  payload_jsonb jsonb NOT NULL, candidate_derived boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id,seq)
);
CREATE TABLE IF NOT EXISTS public.searchable_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL, seq bigint NOT NULL,
  github_login text, display_name text, content text NOT NULL CHECK (length(content) <= 8000),
  source_repo_ids bigint[] NOT NULL, content_hash text NOT NULL, embedding_profile text,
  embedding_actor_user_id bigint, embedding_state text NOT NULL
    CHECK (embedding_state IN ('pending','embedded','skipped_unattributed','failed')),
  embedding vector(1024), claimed_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  search_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english',content)) STORED,
  FOREIGN KEY (session_id,seq) REFERENCES public.session_events,
  CHECK ((embedding_actor_user_id IS NULL) = (embedding_state='skipped_unattributed')),
  CHECK ((embedding IS NOT NULL) = (embedding_state='embedded'))
);
CREATE INDEX IF NOT EXISTS messages_tsv ON public.searchable_messages USING gin(search_tsv);
CREATE INDEX IF NOT EXISTS messages_session ON public.searchable_messages(session_id,seq);
CREATE TABLE IF NOT EXISTS public.memories (
  memory_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), github_repo_id bigint, repo_full_name text, session_id uuid,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 256 AND length(title)<=256),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 8000 AND length(content)<=8000),
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','approved','archived','remediated')),
  created_by_user_id bigint NOT NULL CHECK (created_by_user_id>0), approved_by_user_id bigint,
  modified_by_user_id bigint NOT NULL CHECK (modified_by_user_id>0), reason text CHECK (length(reason)<=1000),
  write_source text NOT NULL CHECK (write_source IN ('human_ui','agent_mcp')),
  write_session_id uuid, write_generation bigint,
  CHECK ((write_session_id IS NULL) = (write_generation IS NULL)),
  revision integer NOT NULL DEFAULT 1, approval_digest text NOT NULL, content_hash text NOT NULL,
  embedding_profile text, embedding_actor_user_id bigint,
  embedding_state text NOT NULL DEFAULT 'skipped_unattributed'
    CHECK (embedding_state IN ('pending','embedded','skipped_unattributed','failed')),
  embedding vector(1024), claimed_until timestamptz,
  search_tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english',title),'A') || setweight(to_tsvector('english',content),'B')) STORED,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (session_id IS NULL OR github_repo_id IS NOT NULL),
  FOREIGN KEY (session_id,github_repo_id) REFERENCES public.sessions(session_id,github_repo_id),
  CHECK ((embedding_actor_user_id IS NULL) = (embedding_state='skipped_unattributed')),
  CHECK ((embedding IS NOT NULL) = (embedding_state='embedded')),
  CHECK (status <> 'approved' OR approved_by_user_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS memories_tsv ON public.memories USING gin(search_tsv);
CREATE INDEX IF NOT EXISTS memories_repo ON public.memories(github_repo_id,status,updated_at DESC);
CREATE TABLE IF NOT EXISTS public.memory_revisions (
  revision_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), memory_id uuid NOT NULL REFERENCES public.memories,
  session_id uuid, generation bigint, CHECK ((session_id IS NULL) = (generation IS NULL)),
  version integer NOT NULL, title text NOT NULL, content text NOT NULL, status text NOT NULL,
  actor_user_id bigint NOT NULL, reason text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (memory_id,version)
);
CREATE INDEX IF NOT EXISTS revisions_turn ON public.memory_revisions(session_id,generation)
  WHERE generation IS NOT NULL;
CREATE TABLE IF NOT EXISTS public.audit_log (
  audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id bigint, action text NOT NULL,
  session_id uuid, generation bigint, target_type text, target_id text, details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.user_credentials (
  github_user_id bigint PRIMARY KEY, ciphertext bytea NOT NULL, version integer NOT NULL DEFAULT 1,
  reauth_required boolean NOT NULL DEFAULT false, embedding_quarantined boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.oauth_states (
  state_hash text PRIMARY KEY, proof bytea NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS public.browser_sessions (
  cookie_hash text PRIMARY KEY, github_user_id bigint NOT NULL, github_login text NOT NULL,
  csrf bytea NOT NULL, auth_epoch bigint NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE TABLE IF NOT EXISTS public.broker_operations (
  op_id text PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions, generation bigint NOT NULL,
  actor_user_id bigint NOT NULL, op_type text NOT NULL, idempotency_key text NOT NULL UNIQUE, payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','dispatched','confirmed','uncertain','revoked','failed')),
  result jsonb, error_code text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.publish_operations (
  op_id text PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions, generation bigint NOT NULL,
  actor_user_id bigint NOT NULL, status text NOT NULL, manifest_id text, target_branch text NOT NULL,
  base_sha text NOT NULL, expected_feature_sha text, override_reason text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.review_runs (
  manifest_id text PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions,
  generation bigint NOT NULL, manifest jsonb NOT NULL, attestations jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.pr_watches (
  watch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL, github_repo_id bigint NOT NULL,
  repo_full_name text NOT NULL, pr_number integer NOT NULL CHECK (pr_number>0),
  mode text NOT NULL DEFAULT 'notify_only' CHECK (mode IN ('notify_only','autonomous_repair')),
  actor_user_id bigint NOT NULL, next_poll_at timestamptz NOT NULL, max_causal_autonomy_budget integer NOT NULL DEFAULT 0
    CHECK (max_causal_autonomy_budget>=0), active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id,github_repo_id) REFERENCES public.sessions(session_id,github_repo_id),
  UNIQUE(session_id,pr_number), UNIQUE(session_id,watch_id)
);
CREATE TABLE IF NOT EXISTS public.pr_observations (
  observation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), watch_id uuid NOT NULL, session_id uuid NOT NULL,
  readiness_state text NOT NULL, head_sha text NOT NULL, summary text NOT NULL, observed_at timestamptz NOT NULL,
  FOREIGN KEY (session_id,watch_id) REFERENCES public.pr_watches(session_id,watch_id)
);
CREATE TABLE IF NOT EXISTS public.pending_session_deliveries (
  delivery_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delivery_key text NOT NULL UNIQUE,
  session_id uuid NOT NULL REFERENCES public.sessions, watch_id uuid, actor_user_id bigint NOT NULL,
  kind text NOT NULL CHECK(kind IN ('pr_notification','autonomous_repair','wake_timer')), payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed','dead_letter')),
  attempts integer NOT NULL DEFAULT 0, next_retry_at timestamptz NOT NULL, last_error text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id,watch_id) REFERENCES public.pr_watches(session_id,watch_id)
);
CREATE TABLE IF NOT EXISTS public.turn_admissions (
  delivery_key text PRIMARY KEY, session_id uuid NOT NULL REFERENCES public.sessions, actor_user_id bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS public.wake_timers (
  timer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid NOT NULL REFERENCES public.sessions,
  actor_user_id bigint NOT NULL, run_at timestamptz NOT NULL, reason text NOT NULL, fired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.github_http_cache (
  cache_key text PRIMARY KEY, etag text NOT NULL, payload_json jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE VIEW public.v_sessions WITH (security_barrier=true) AS
  SELECT session_id,title,github_repo_id,repo_full_name,github_login,display_name,status,created_at,updated_at
  FROM public.sessions;
CREATE OR REPLACE VIEW public.v_session_events WITH (security_barrier=true) AS
  SELECT e.session_id,s.github_repo_id,e.seq,e.event_type,e.actor_user_id,e.redacted_text,e.source_repo_ids,e.created_at
  FROM public.session_events e JOIN public.sessions s USING(session_id)
  WHERE NOT e.candidate_derived AND cardinality(e.source_repo_ids)>0
    AND NOT EXISTS (SELECT 1 FROM public.memory_revisions r
      WHERE r.session_id=e.session_id AND r.generation=e.generation);
CREATE OR REPLACE VIEW public.v_searchable_messages WITH (security_barrier=true) AS
  SELECT m.id,m.session_id,s.github_repo_id,s.repo_full_name,m.github_login,m.display_name,s.status,
         m.content,m.search_tsv,m.source_repo_ids,m.created_at
  FROM public.searchable_messages m JOIN public.sessions s USING(session_id)
  JOIN public.session_events e USING(session_id,seq)
  WHERE NOT e.candidate_derived AND cardinality(m.source_repo_ids)>0
    AND NOT EXISTS (SELECT 1 FROM public.memory_revisions r
      WHERE r.session_id=e.session_id AND r.generation=e.generation);
CREATE OR REPLACE VIEW public.v_memories WITH (security_barrier=true) AS
  SELECT m.memory_id,m.github_repo_id,m.session_id,
         coalesce(m.repo_full_name,s.repo_full_name,(
           SELECT s2.repo_full_name FROM public.sessions s2
           WHERE s2.github_repo_id=m.github_repo_id ORDER BY s2.updated_at DESC LIMIT 1
         )) AS repo_full_name,
         m.title,m.content,m.revision,m.search_tsv,m.created_at,m.updated_at,m.status
  FROM public.memories m LEFT JOIN public.sessions s USING(session_id) WHERE m.status='approved';
CREATE OR REPLACE VIEW public.v_review_runs WITH (security_barrier=true) AS
  SELECT manifest_id,session_id,github_repo_id,r.generation,r.created_at FROM public.review_runs r JOIN public.sessions USING(session_id);
CREATE OR REPLACE VIEW public.v_pr_watches WITH (security_barrier=true) AS
  SELECT watch_id,session_id,github_repo_id,repo_full_name,pr_number,mode,active,updated_at FROM public.pr_watches;

CREATE OR REPLACE FUNCTION public.append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append only' USING ERRCODE='42501';
END $$;
CREATE OR REPLACE TRIGGER audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.append_only();
CREATE OR REPLACE TRIGGER revisions_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.memory_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.append_only();

-- One canonical representation for both human and Toolbox mutations. Embedding
-- bookkeeping is deliberately not a reviewed content change.
CREATE OR REPLACE FUNCTION public.memory_version() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF concat_ws(E'\n',NEW.title,NEW.content,NEW.reason) ~* '(gh[pousr]_|github_pat_|-----BEGIN [A-Z0-9 ]*PRIVATE KEY)' THEN
    RAISE EXCEPTION 'unredacted memory' USING ERRCODE='22023';
  END IF;
  -- Only a candidate function supplies a fenced writing turn. A later human
  -- action must not inherit the previous writer's session or generation.
  IF current_user <> 'archon_memory_owner' THEN
    NEW.write_session_id := NULL;
    NEW.write_generation := NULL;
  END IF;
  NEW.revision := CASE WHEN TG_OP='INSERT' THEN 1 ELSE OLD.revision+1 END;
  NEW.approval_digest := encode(sha256(convert_to(jsonb_build_array(
    NEW.title,NEW.content,NEW.github_repo_id,NEW.revision)::text,'UTF8')),'hex');
  NEW.content_hash := NEW.approval_digest;
  NEW.updated_at := now();
  NEW.embedding := NULL;
  NEW.claimed_until := NULL;
  SELECT embedding_profile INTO NEW.embedding_profile FROM public.system_state;
  NEW.embedding_actor_user_id := CASE WHEN NEW.status='approved' THEN NEW.approved_by_user_id END;
  NEW.embedding_state := CASE WHEN NEW.embedding_actor_user_id IS NULL THEN 'skipped_unattributed' ELSE 'pending' END;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER version_memory BEFORE INSERT OR UPDATE OF title,content,github_repo_id,status ON public.memories
  FOR EACH ROW EXECUTE FUNCTION public.memory_version();
CREATE OR REPLACE FUNCTION public.record_memory() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO public.memory_revisions(memory_id,version,title,content,status,actor_user_id,reason,session_id,generation)
    VALUES(NEW.memory_id,NEW.revision,NEW.title,NEW.content,NEW.status,NEW.modified_by_user_id,NEW.reason,
           NEW.write_session_id,NEW.write_generation);
  INSERT INTO public.audit_log(actor_user_id,action,session_id,generation,target_type,target_id,details)
    VALUES(NEW.modified_by_user_id,'memory.'||NEW.status,coalesce(NEW.write_session_id,NEW.session_id),
           NEW.write_generation,'memory',NEW.memory_id,
           jsonb_build_object('revision',NEW.revision,'source',NEW.write_source));
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER record_memory AFTER INSERT OR UPDATE OF title,content,github_repo_id,status ON public.memories
  FOR EACH ROW EXECUTE FUNCTION public.record_memory();

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_memory(),public.memory_version(),public.append_only() FROM PUBLIC;
GRANT SELECT ON public.v_sessions,public.v_session_events,public.v_searchable_messages,public.v_memories,
  public.v_review_runs,public.v_pr_watches TO archon_search_mcp_ro;
GRANT SELECT, INSERT, UPDATE ON public.sessions,public.searchable_messages,public.memories,public.user_credentials,
  public.broker_operations,public.publish_operations,public.review_runs,public.pr_watches,public.pending_session_deliveries,
  public.wake_timers,public.github_http_cache,public.instance_leases TO archon_app;
GRANT SELECT,UPDATE ON public.system_state TO archon_app;
GRANT DELETE ON public.searchable_messages TO archon_app;
GRANT SELECT,INSERT,DELETE ON public.oauth_states TO archon_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.browser_sessions TO archon_app;
GRANT SELECT,INSERT ON public.memory_revisions,public.session_events,public.pr_observations,public.turn_admissions TO archon_app;
GRANT SELECT ON public.schema_migrations TO archon_migrator;
GRANT INSERT ON public.audit_log TO archon_app;
GRANT SELECT ON public.sessions,public.system_state TO archon_memory_owner;
GRANT SELECT ON public.instance_leases TO archon_memory_owner;
GRANT UPDATE(generation) ON public.sessions TO archon_memory_owner;
GRANT UPDATE(instance_epoch) ON public.system_state TO archon_memory_owner;
GRANT SELECT,INSERT,UPDATE ON public.memories TO archon_memory_owner;
GRANT INSERT ON public.memory_revisions,public.audit_log TO archon_memory_owner;
RESET ROLE;
