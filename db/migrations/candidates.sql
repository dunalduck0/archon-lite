-- Invoker-only trigger; no new application grants or callable routines.
CREATE FUNCTION public.guard_candidate() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  explanation text;
  raw_secret CONSTANT text := 'gh[pousr]_|github_pat_|-----BEGIN [^-]*PRIVATE KEY';
BEGIN
  IF TG_TABLE_NAME = 'memory_revisions' THEN
    explanation := NEW.reason;
  END IF;
  IF octet_length(NEW.title) NOT BETWEEN 1 AND 512
     OR octet_length(NEW.content) NOT BETWEEN 1 AND 65536
     OR octet_length(explanation) NOT BETWEEN 1 AND 2048
     OR NEW.title ~* raw_secret OR NEW.content ~* raw_secret OR explanation ~* raw_secret THEN
    RAISE EXCEPTION 'Invalid candidate text' USING ERRCODE='23514';
  END IF;

  IF TG_TABLE_NAME = 'memories' THEN
    -- Ordered JSONB arrays distinguish separators, quoting and embedded newlines.
    NEW.content_hash := encode(sha256(convert_to(
      jsonb_build_array(NEW.title, NEW.content)::text, 'UTF8')), 'hex');
    NEW.approval_digest := encode(sha256(convert_to(
      jsonb_build_array(NEW.title, NEW.content, NEW.github_repo_id, NEW.revision)::text, 'UTF8')), 'hex');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_candidate() FROM PUBLIC;

CREATE TRIGGER candidate_insert BEFORE INSERT ON public.memories
  FOR EACH ROW WHEN (NEW.status='candidate') EXECUTE FUNCTION public.guard_candidate();
CREATE TRIGGER candidate_change BEFORE UPDATE ON public.memories
  FOR EACH ROW WHEN (NEW.status='candidate' OR (OLD.status='candidate' AND NEW.status='archived'))
  EXECUTE FUNCTION public.guard_candidate();
CREATE TRIGGER candidate_history BEFORE INSERT ON public.memory_revisions
  FOR EACH ROW WHEN (NEW.source='agent_sdk') EXECUTE FUNCTION public.guard_candidate();
