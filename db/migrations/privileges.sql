-- First installation only, in the same transaction as 001_storage.sql.
-- The cluster operator provisions the dedicated DB and its bootstrap peer.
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
