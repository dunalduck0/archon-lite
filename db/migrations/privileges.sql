-- First installation only, in the same transaction as 001_storage.sql.
-- The cluster operator provisions the dedicated DB and its bootstrap peer.
-- The new roles inherit PUBLIC. Compare existing grants with initdb's policy
-- before applying our own revocations or trusting a live catalog fingerprint.
DO $$
BEGIN
  IF EXISTS (
    WITH existing(classoid, objoid, objsubid, acl) AS (
      SELECT 'pg_class'::regclass, oid, 0, relacl FROM pg_class
        WHERE relnamespace='pg_catalog'::regnamespace
      UNION ALL SELECT 'pg_class'::regclass, attrelid, attnum, attacl
        FROM pg_attribute JOIN pg_class ON pg_class.oid=attrelid
        WHERE relnamespace='pg_catalog'::regnamespace AND attacl IS NOT NULL
      UNION ALL SELECT 'pg_proc'::regclass, oid, 0, proacl FROM pg_proc
        WHERE pronamespace='pg_catalog'::regnamespace
      UNION ALL SELECT 'pg_namespace'::regclass, oid, 0, nspacl FROM pg_namespace
    )
    SELECT classoid, objoid, objsubid, privilege_type, is_grantable
      FROM existing CROSS JOIN LATERAL aclexplode(acl) WHERE grantee=0
    EXCEPT (
      SELECT classoid, objoid, objsubid, privilege_type, is_grantable
        FROM pg_init_privs CROSS JOIN LATERAL aclexplode(initprivs)
        WHERE privtype='i' AND grantee=0
      -- initdb creates information_schema after populating pg_init_privs.
      UNION ALL SELECT 'pg_namespace'::regclass, 'information_schema'::regnamespace, 0, 'USAGE', false
    )
  ) OR EXISTS (SELECT FROM pg_parameter_acl CROSS JOIN LATERAL aclexplode(paracl) WHERE grantee=0)
    OR EXISTS (SELECT FROM pg_default_acl CROSS JOIN LATERAL aclexplode(defaclacl) WHERE grantee=0)
    OR EXISTS (SELECT FROM pg_tablespace CROSS JOIN LATERAL aclexplode(spcacl) WHERE grantee=0)
    OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
    OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
    OR EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner)))
               WHERE p.prosecdef AND grantee=0)
  THEN
    RAISE EXCEPTION 'Unexpected initial PostgreSQL privileges or objects' USING ERRCODE='42501';
  END IF;
END $$;

-- The rule views parse disk, not the live configuration. Require a server
-- start/reload after both files settled (pg_stat_file has second precision).
-- Only this fixed boolean is exposed; no file paths, contents or reload rights.
CREATE SCHEMA archon_guard AUTHORIZATION archon_admin;
REVOKE ALL ON SCHEMA archon_guard FROM PUBLIC;
CREATE FUNCTION archon_guard.peer_policy_valid() RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  -- Only accept the load timestamp inherited from the postmaster at fork.
  -- A backend that handled a later SIGHUP cannot attest to what new peers use.
  SELECT pg_conf_load_time() <= (SELECT backend_start FROM pg_stat_activity WHERE pid=pg_backend_pid())
    AND (SELECT bool_and(greatest(info.modification,info.change) + interval '1 second' <= pg_conf_load_time())
          FROM (VALUES (current_setting('hba_file')), (current_setting('ident_file'))) files(path)
          CROSS JOIN LATERAL pg_stat_file(files.path) info)
    AND (SELECT jsonb_agg(jsonb_build_array(type,database,user_name,auth_method,options,error,
              file_name=current_setting('hba_file')) ORDER BY rule_number) FROM pg_hba_file_rules) = '[
      ["local",["archon_lite"],["archon_app"],"peer",["map=archon_local"],null,true],
      ["local",["archon_lite"],["archon_migrator"],"peer",["map=archon_local"],null,true],
      ["local",["archon_lite"],["archon_admin"],"peer",["map=archon_local"],null,true],
      ["local",["all"],["all"],"reject",null,null,true]]'::jsonb
    AND (SELECT jsonb_agg(jsonb_build_array(map_name,sys_name,pg_username,error,
              file_name=current_setting('ident_file')) ORDER BY map_number) FROM pg_ident_file_mappings) = '[
      ["archon_local","archon-lite","archon_app",null,true],
      ["archon_local","archon-migrator","archon_migrator",null,true],
      ["archon_local","archon-admin","archon_admin",null,true]]'::jsonb
$$;
REVOKE ALL ON FUNCTION archon_guard.peer_policy_valid() FROM PUBLIC;
DO $$
BEGIN
  IF archon_guard.peer_policy_valid() IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid or stale PostgreSQL peer policy' USING ERRCODE='28000';
  END IF;
END $$;

CREATE ROLE archon_owner NOLOGIN;
CREATE ROLE archon_migrator LOGIN NOINHERIT CONNECTION LIMIT 2;
CREATE ROLE archon_app LOGIN NOINHERIT CONNECTION LIMIT 12;
GRANT archon_owner TO archon_migrator WITH INHERIT FALSE, SET TRUE;
ALTER ROLE archon_app SET statement_timeout = '5s';
ALTER ROLE archon_app SET lock_timeout = '1s';
ALTER ROLE archon_app SET work_mem = '4MB';
ALTER ROLE archon_app SET search_path = pg_catalog, public;

REVOKE ALL ON DATABASE postgres, template1, archon_lite FROM PUBLIC;
GRANT CONNECT ON DATABASE archon_lite TO archon_app, archon_migrator;
ALTER SCHEMA public OWNER TO archon_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO archon_app, archon_migrator;
GRANT USAGE ON SCHEMA archon_guard TO archon_app, archon_owner;
GRANT EXECUTE ON FUNCTION archon_guard.peer_policy_valid() TO archon_app, archon_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE archon_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Even --no-role-passwords reads privileged role attributes via pg_roles.
REVOKE SELECT ON pg_catalog.pg_roles FROM PUBLIC;
GRANT SELECT (oid, rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
              rolcanlogin, rolreplication, rolconnlimit, rolbypassrls, rolconfig)
  ON pg_catalog.pg_roles TO archon_app, archon_owner, archon_migrator;

DO $$
DECLARE routine regprocedure;
BEGIN
  FOR routine IN
    SELECT oid::regprocedure FROM pg_catalog.pg_proc
    WHERE pronamespace='pg_catalog'::regnamespace AND
      (proname LIKE 'lo\_%' OR proname IN ('loopen','loread','lowrite','pg_read_file',
       'pg_read_binary_file','pg_ls_dir','pg_stat_file','pg_reload_conf','pg_terminate_backend',
       'pg_cancel_backend','pg_log_backend_memory_context','pg_create_restore_point'))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', routine);
  END LOOP;
END $$;

CREATE EXTENSION vector WITH SCHEMA public;
CREATE EXTENSION pg_trgm WITH SCHEMA public;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vector(public.vector,integer,boolean), public.vector_norm(public.vector),
  public.cosine_distance(public.vector, public.vector), public.similarity(text,text)
  TO archon_owner, archon_app;
