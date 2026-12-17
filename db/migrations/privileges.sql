DO $policy$
DECLARE f regprocedure;
BEGIN
  -- A dedicated cluster must not leave implicit login/TEMP rights on the
  -- stock auxiliary databases. Never change ACLs on unrelated user databases.
  IF current_database() IN ('postgres','template0','template1') THEN
    RAISE EXCEPTION 'A dedicated application database is required';
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_hba_file_rules
    WHERE error IS NOT NULL
      OR (auth_method NOT IN ('scram-sha-256','reject')
        AND NOT coalesce(type = 'local' AND auth_method = 'peer'
          AND user_name IS NOT NULL AND cardinality(user_name) > 0
          AND user_name <@ ARRAY['postgres','archon_admin'], false))
      OR (auth_method <> 'reject'
        AND type <> 'local'
        AND type <> 'hostssl'
        AND NOT coalesce(
          type = 'host' AND (
            (address = '127.0.0.1' AND netmask = '255.255.255.255')
            OR (address = '::1' AND netmask = 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
          ),
          false))) THEN
    RAISE EXCEPTION 'Dedicated cluster requires SCRAM-SHA-256 and hostssl for non-loopback authentication';
  END IF;
  -- Activate the validated on-disk pg_hba.conf before runtime logins commit.
  PERFORM set_config('archon.hba_before', pg_catalog.pg_conf_load_time()::text, true);
  IF NOT pg_catalog.pg_reload_conf() THEN
    RAISE EXCEPTION 'Failed to reload validated pg_hba.conf policy';
  END IF;
  REVOKE ALL ON DATABASE postgres,template1 FROM PUBLIC,
    archon_migrator,archon_app,archon_search_mcp_ro,archon_memory_mcp;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO archon_migrator,archon_app,archon_search_mcp_ro,archon_memory_mcp',current_database());
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='pg_catalog'::regnamespace AND
    proname ~ '^(pg_(try_)?advisory_|pg_(notify|terminate_backend|cancel_backend|reload_conf|read_file|read_binary_file|ls_dir|stat_file|log_backend_memory_context|create_restore_point|switch_wal|export_snapshot|replication_origin_|logical_slot_|create_logical_replication_slot|create_physical_replication_slot)|lo_|loread|lowrite|dblink)'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',f);
  END LOOP;
  -- Only the application and schema owner need the extension routines.
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
    JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e'
    JOIN pg_extension e ON d.refclassid='pg_extension'::regclass AND e.oid=d.refobjid
    WHERE p.pronamespace='public'::regnamespace AND e.extname IN ('vector','pg_trgm')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO archon_owner,archon_app',f);
  END LOOP;
END $policy$;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_try_advisory_lock(bigint) TO archon_app;
REVOKE EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(bigint) FROM archon_migrator;
ALTER SCHEMA public OWNER TO archon_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO archon_app,archon_migrator,archon_search_mcp_ro,archon_memory_mcp,archon_memory_owner;
GRANT USAGE,CREATE ON SCHEMA public TO archon_owner;
ALTER ROLE archon_search_mcp_ro SET statement_timeout='5s';
ALTER ROLE archon_search_mcp_ro SET lock_timeout='1s';
ALTER ROLE archon_search_mcp_ro SET work_mem='4MB';
ALTER ROLE archon_search_mcp_ro SET default_transaction_read_only=on;
ALTER ROLE archon_search_mcp_ro CONNECTION LIMIT 6;
ALTER ROLE archon_memory_mcp SET statement_timeout='5s';
ALTER ROLE archon_memory_mcp SET lock_timeout='1s';
ALTER ROLE archon_memory_mcp SET idle_in_transaction_session_timeout='5s';
ALTER ROLE archon_memory_mcp CONNECTION LIMIT 6;
-- Confirm SIGHUP reload activation at a top-level statement boundary.
SELECT pg_catalog.pg_sleep(0.05);
DO $confirm_hba$
BEGIN
  IF pg_catalog.pg_conf_load_time() <= current_setting('archon.hba_before')::timestamptz THEN
    RAISE EXCEPTION 'Timed out confirming pg_hba.conf reload activation';
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_hba_file_rules
    WHERE error IS NOT NULL
      OR (auth_method NOT IN ('scram-sha-256','reject')
        AND NOT coalesce(type = 'local' AND auth_method = 'peer'
          AND user_name IS NOT NULL AND cardinality(user_name) > 0
          AND user_name <@ ARRAY['postgres','archon_admin'], false))
      OR (auth_method <> 'reject'
        AND type <> 'local'
        AND type <> 'hostssl'
        AND NOT coalesce(
          type = 'host' AND (
            (address = '127.0.0.1' AND netmask = '255.255.255.255')
            OR (address = '::1' AND netmask = 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
          ),
          false))) THEN
    RAISE EXCEPTION 'Dedicated cluster requires SCRAM-SHA-256 and hostssl for non-loopback authentication';
  END IF;
END $confirm_hba$;
