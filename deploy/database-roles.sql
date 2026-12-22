-- Shared by operator setup and isolated restoration. Database backups do not include cluster roles.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'archon_migrate') THEN
    CREATE ROLE archon_migrate LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'archon_app') THEN
    CREATE ROLE archon_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'archon_operator') THEN
    CREATE ROLE archon_operator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  ALTER ROLE archon_migrate LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ALTER ROLE archon_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ALTER ROLE archon_operator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  EXECUTE format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO archon_migrate, archon_app, archon_operator', current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO archon_migrate;
GRANT USAGE ON SCHEMA public TO archon_app;
GRANT USAGE ON SCHEMA public TO archon_operator;
DO $$
BEGIN
  IF to_regclass('public.identity_members') IS NOT NULL THEN
    ALTER TABLE public.identity_members OWNER TO archon_migrate;
    REVOKE ALL ON public.identity_members FROM PUBLIC;
    REVOKE ALL ON public.identity_members FROM archon_app, archon_operator;
    REVOKE UPDATE (github_id, login, admitted_at), INSERT (github_id, login, admitted_at) ON public.identity_members FROM archon_app;
    GRANT SELECT, UPDATE (login) ON public.identity_members TO archon_app;
    GRANT SELECT, INSERT (github_id) ON public.identity_members TO archon_operator;
  END IF;
  IF to_regclass('public.identity_sessions') IS NOT NULL THEN
    ALTER TABLE public.identity_sessions OWNER TO archon_migrate;
    REVOKE ALL ON public.identity_sessions FROM PUBLIC;
    GRANT SELECT, INSERT, DELETE ON public.identity_sessions TO archon_app;
  END IF;
  IF to_regclass('public.identity_migrations') IS NOT NULL THEN
    ALTER TABLE public.identity_migrations OWNER TO archon_migrate;
    REVOKE ALL ON public.identity_migrations FROM PUBLIC;
    GRANT SELECT ON public.identity_migrations TO archon_app;
    GRANT SELECT ON public.identity_migrations TO archon_operator;
  END IF;
END $$;
