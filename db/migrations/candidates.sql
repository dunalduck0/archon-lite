GRANT CREATE ON SCHEMA public TO archon_memory_owner;
SET LOCAL ROLE archon_memory_owner;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.check_candidate_fence(
  p_actor_user_id bigint,p_session_id uuid,p_expected_generation bigint,p_instance_epoch bigint,p_repo bigint
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM FROM public.system_state s JOIN public.instance_leases l USING(singleton,instance_epoch,restore_epoch)
    WHERE NOT recovery_mode AND s.instance_epoch=p_instance_epoch AND s.instance_epoch>0 AND EXISTS (
      SELECT FROM pg_catalog.pg_locks WHERE locktype='advisory' AND pid=l.backend_pid AND granted
        AND classid=0 AND objid=74004 AND objsubid=1) FOR SHARE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RecoveryModeBlockedError: recovery or stale instance' USING ERRCODE='P0401';
  END IF;
  PERFORM FROM public.sessions WHERE session_id=p_session_id AND holder_user_id=p_actor_user_id
    AND generation=p_expected_generation AND (p_repo IS NULL OR github_repo_id=p_repo) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GenerationStaleError: session, actor or generation mismatch' USING ERRCODE='P0402';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.save_candidate_memory(
  p_actor_user_id bigint,p_github_repo_id bigint,p_session_id uuid,p_expected_generation bigint,
  p_instance_epoch bigint,p_title text,p_content text
) RETURNS TABLE(memory_id uuid,revision integer) LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF p_github_repo_id IS NULL THEN
    RAISE EXCEPTION 'GenerationStaleError: missing session repository' USING ERRCODE='P0402';
  END IF;
  PERFORM public.check_candidate_fence(p_actor_user_id,p_session_id,p_expected_generation,p_instance_epoch,p_github_repo_id);
  RETURN QUERY INSERT INTO public.memories AS m
    (github_repo_id,session_id,title,content,created_by_user_id,modified_by_user_id,write_source,write_session_id,write_generation)
    VALUES(p_github_repo_id,p_session_id,p_title,p_content,p_actor_user_id,p_actor_user_id,'agent_mcp',p_session_id,p_expected_generation)
    RETURNING m.memory_id,m.revision;
END $$;

-- Lock the candidate before the final fence so a blocked edit does not hold
-- Stop or recovery hostage. A failed fence rolls back the triggers as well.
CREATE OR REPLACE FUNCTION public.edit_candidate_memory(
  p_actor_user_id bigint,p_session_id uuid,p_expected_generation bigint,p_instance_epoch bigint,
  p_allowed_repo_ids bigint[],p_memory_id uuid,p_title text,p_content text,p_reason text
) RETURNS TABLE(memory_id uuid,revision integer) LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  RETURN QUERY UPDATE public.memories m SET title=p_title,content=p_content,reason=p_reason,
    modified_by_user_id=p_actor_user_id,write_source='agent_mcp',write_session_id=p_session_id,write_generation=p_expected_generation
    WHERE m.memory_id=p_memory_id AND m.status='candidate' AND m.github_repo_id=ANY(p_allowed_repo_ids)
    RETURNING m.memory_id,m.revision;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate unavailable' USING ERRCODE='42501'; END IF;
  PERFORM public.check_candidate_fence(p_actor_user_id,p_session_id,p_expected_generation,p_instance_epoch,NULL);
END $$;

CREATE OR REPLACE FUNCTION public.archive_memory(
  p_actor_user_id bigint,p_session_id uuid,p_expected_generation bigint,p_instance_epoch bigint,
  p_allowed_repo_ids bigint[],p_memory_id uuid,p_reason text
) RETURNS TABLE(memory_id uuid,revision integer) LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  RETURN QUERY UPDATE public.memories m SET status='archived',reason=p_reason,
    modified_by_user_id=p_actor_user_id,write_source='agent_mcp',write_session_id=p_session_id,write_generation=p_expected_generation
    WHERE m.memory_id=p_memory_id AND m.status='candidate' AND m.github_repo_id=ANY(p_allowed_repo_ids)
    RETURNING m.memory_id,m.revision;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate unavailable' USING ERRCODE='42501'; END IF;
  PERFORM public.check_candidate_fence(p_actor_user_id,p_session_id,p_expected_generation,p_instance_epoch,NULL);
END $$;
REVOKE ALL ON FUNCTION public.check_candidate_fence,public.save_candidate_memory,public.edit_candidate_memory,
  public.archive_memory FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_candidate_memory,public.edit_candidate_memory,public.archive_memory TO archon_memory_mcp;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM archon_memory_owner;
