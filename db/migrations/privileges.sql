DO $policy$
DECLARE f regprocedure;
BEGIN
  -- A dedicated cluster must not leave implicit login/TEMP rights on the
  -- stock auxiliary databases. Never change ACLs on unrelated user databases.
  IF current_database()<>'postgres' THEN
    REVOKE CONNECT,TEMPORARY ON DATABASE postgres FROM PUBLIC;
  END IF;
  REVOKE CONNECT,TEMPORARY ON DATABASE template1 FROM PUBLIC;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO archon_migrator,archon_app,archon_search_mcp_ro,archon_memory_mcp',current_database());
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='pg_catalog'::regnamespace AND
    proname ~ '^(pg_(try_)?advisory_|pg_(notify|terminate_backend|cancel_backend|reload_conf|read_file|read_binary_file|ls_dir|stat_file|log_backend_memory_context|create_restore_point|switch_wal|export_snapshot|replication_origin_|logical_slot_|create_logical_replication_slot|create_physical_replication_slot)|lo_|loread|lowrite|dblink)'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',f);
  END LOOP;
END $policy$;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_try_advisory_lock(bigint) TO archon_app;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(bigint) TO archon_migrator;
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
