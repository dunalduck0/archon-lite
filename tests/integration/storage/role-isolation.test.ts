import { connect } from 'node:net';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { loadConfig } from '../../../src/shared/index.js';
import { withFreshStorage, withStorage } from './fixture.js';

it('A-05: rejects even a reachable TCP endpoint and all implicit or credential overrides', async () => {
  const host = process.env.ARCHON_TEST_PG_HOST;
  expect(host).toBe('127.0.0.1');
  const probe = connect(Number(process.env.ARCHON_TEST_PG_PORT), host);
  try {
    await once(probe, 'connect');
  } finally {
    probe.destroy();
  }
  const image = `example.invalid/workspace@sha256:${'a'.repeat(64)}`;
  const env = {
    NODE_ENV: 'test', AUTH_MODE: 'cli', CLI_DEV_PORT: '3001', PUBLIC_ORIGINS: 'http://127.0.0.1:3001',
    RUNTIME_DIRECTORY: '/run/archon-lite', CREDENTIALS_DIRECTORY: '/run/credentials/archon-lite',
    ALLOWED_GITHUB_USER_IDS: '1', DEFAULT_WORKSPACE_IMAGE: image, WORKSPACE_IMAGE_ALLOWLIST: image,
    PGHOST: '/run/archon-pg', PGDATABASE: 'archon_lite',
  };
  expect(loadConfig(env).postgres.user).toBe('archon_app');
  for (const override of [
    { PGHOST: host }, { PGHOST: undefined }, { PGHOST: 'postgresql://localhost' },
    { PGHOST: 'relative' }, { PGSERVICE: 'other' }, { PGPASSWORD: 'forbidden' },
    { PGUSER: 'archon_admin' }, { DATABASE_URL: 'postgresql://localhost' }, { PGSSLMODE: 'require' },
  ]) expect(() => loadConfig({ ...env, ...override })).toThrow(/PGHOST|overrides/);
});

it('A-05: binds each maintenance operation to its peer and rejects unsafe socket ACLs', async () => {
  await withStorage(({ peer, run, chmod, socket }) => {
    expect(peer.hasTcpListener()).toBe(false);
    expect(peer.query('archon-lite', 'archon_app', 'SELECT current_user')).toBe('archon_app');
    expect(peer.query('archon-migrator', 'archon_migrator', 'SELECT current_user')).toBe('archon_migrator');
    expect(() => peer.query('unmapped', 'archon_app', 'SELECT 1')).toThrow(/Peer authentication/);
    expect(() => peer.query('archon-lite', 'archon_admin', 'SELECT 1')).toThrow(/Peer authentication/);
    const validate = 'await storage.validateMigrations(config)';
    run('daemon', validate);
    expect(() => run('bootstrap', 'await storage.bootstrapRolesAndSchema(config)', 'archon-lite')).toThrow(/ConfigError/);
    expect(() => run('daemon', validate, 'archon-admin')).toThrow(/ConfigError/);
    for (const extra of ['password', 'connectionString', 'service', 'ssl', 'user', 'host']) {
      expect(() => run('daemon', `config.${extra} = 'invalid'; ${validate}`)).toThrow(/ConfigError/);
    }
    chmod('2777');
    expect(() => run('daemon', validate)).toThrow(/ConfigError/);
    chmod('2750');
    chmod('0777', `${socket}/.s.PGSQL.5432`);
    expect(() => run('daemon', validate)).toThrow(/ConfigError/);
  });
});

it('A-05: grants only operational access; neither ordinary peer can export privileged roles', async () => {
  await withStorage(({ peer, denied, admin, run }) => {
    const app = (sql: string) => peer.query('archon-lite', 'archon_app', sql);
    expect(app(`SELECT current_setting('statement_timeout'), current_setting('lock_timeout'),
      current_setting('work_mem'), rolconnlimit FROM pg_roles WHERE rolname=current_user`)).toBe('5s|1s|4MB|12');
    expect(denied('daemon', 'SELECT pg_sleep(10)')).toMatch(/57014/);
    run('daemon', `
      import assert from 'node:assert/strict';
      import { Client } from 'pg';
      const options = { host:config.host, database:config.database, user:config.user };
      const owner = new Client(options);
      const waiter = new Client(options);
      await owner.connect();
      await waiter.connect();
      try {
        await owner.query('BEGIN; SELECT FROM public.system_state FOR UPDATE');
        await assert.rejects(waiter.query('SELECT FROM public.system_state FOR UPDATE'), {code:'55P03'});
      } finally {
        await owner.end();
        await waiter.end();
      }
    `);
    expect(denied('daemon', 'SELECT * FROM public.audit_log')).toMatch(/42501/);
    expect(app(`SELECT count(*) FROM public.schema_migrations WHERE name='candidates'`)).toBe('1');
    expect(app(`SELECT count(*) FROM pg_proc WHERE proname='guard_candidate'
      AND proowner='archon_owner'::regrole AND NOT prosecdef
      AND NOT has_function_privilege(oid,'EXECUTE')`)).toBe('1');
    for (const value of ["'ghu_canary'", "'ghp_canary'", "'github_pat_canary'",
      "'-----BEGIN PRIVATE KEY-----'", "repeat('x',65537)"]) {
      expect(denied('daemon', `INSERT INTO public.memories(title,content,content_hash,approval_digest,source)
        VALUES ('title',${value},'hash','digest','agent_sdk')`)).toMatch(/23514/);
    }
    expect(app('SELECT count(*) FROM public.memories')).toBe('0');
    expect(app(`SELECT bool_or(pg_has_role(oid,'MEMBER')) FROM pg_roles WHERE rolname<>current_user`)).toBe('f');
    expect(app(`SELECT count(*) FROM pg_database WHERE datname IN ('postgres','template1')
      AND (has_database_privilege(oid,'CONNECT') OR has_database_privilege(oid,'TEMP'))`)).toBe('0');
    for (const command of ['daemon', 'migrate'] as const) {
      expect(denied(command)).toMatch(/permission denied/i);
      for (const sql of ['SET ROLE archon_admin', 'CREATE ROLE unexpected', 'SELECT * FROM pg_authid']) {
        expect(denied(command, sql)).toMatch(/42501/);
      }
    }
    for (const sql of [
      'SET ROLE archon_owner', 'SET ROLE archon_migrator', 'CREATE TABLE public.bad(id int)',
      'CREATE TEMP TABLE bad(id int)', 'ALTER TABLE public.sessions ADD bad text',
      'UPDATE public.schema_migrations SET checksum=null', 'SELECT lo_create(0)',
    ]) expect(denied('daemon', sql)).toMatch(/42501/);
    app("INSERT INTO public.audit_log(action) VALUES ('record')");
    for (const table of ['audit_log', 'memory_revisions']) {
      for (const sql of [`DELETE FROM public.${table}`, `UPDATE public.${table} SET created_at=now()`,
        `TRUNCATE public.${table}`]) expect(denied('daemon', sql)).toMatch(/42501/);
    }
    expect(() => admin('DELETE FROM public.audit_log')).toThrow();
    expect(admin('SELECT count(*) FROM public.audit_log')).toBe('1');
  });
});

it('A-05: first bootstrap rejects unexpected initial grants without recording a baseline', async () => {
  await withFreshStorage(({ admin, run }) => {
    const bootstrap = 'await storage.bootstrapRolesAndSchema(config)';
    for (const grant of [
      'SELECT ON pg_catalog.pg_authid', 'SELECT (starelid) ON pg_catalog.pg_statistic',
      'SET ON PARAMETER session_replication_role',
    ]) {
      admin(`GRANT ${grant} TO PUBLIC`);
      expect(() => run('bootstrap', bootstrap)).toThrow(/42501/);
      expect(admin(`SELECT to_regclass('public.schema_migrations') IS NULL
        AND to_regrole('archon_app') IS NULL`)).toBe('t');
      admin(`REVOKE ${grant} FROM PUBLIC`);
    }
    run('bootstrap', bootstrap);
    run('daemon', 'await storage.validateMigrations(config)');
  });
});

it('A-05: rejects catalog relation, column and parameter grant drift on all validation paths', async () => {
  await withStorage(({ admin, run }) => {
    const validate = 'await storage.validateMigrations(config)';
    for (const grant of [
      'SELECT ON pg_catalog.pg_statistic', 'SELECT (loid) ON pg_catalog.pg_largeobject',
      'SET ON PARAMETER session_replication_role',
    ]) {
      admin(`GRANT ${grant} TO archon_app`);
      expect(() => run('daemon', validate)).toThrow(/drift/);
      expect(() => run('migrate', 'await storage.runMigrations(config)')).toThrow(/drift/);
      expect(() => run('bootstrap', 'await storage.bootstrapRolesAndSchema(config)')).toThrow(/drift/);
      admin(`REVOKE ${grant} FROM archon_app`);
      run('daemon', validate);
    }
  });
});

it('A-05: fails closed on grants, checksum and live schema drift, even on repeat bootstrap', async () => {
  await withStorage(({ admin, run }) => {
    const validate = 'await storage.validateMigrations(config)';
    for (const [change, undo] of [
      ['GRANT UPDATE ON public.audit_log TO archon_app', 'REVOKE UPDATE ON public.audit_log FROM archon_app'],
      ['GRANT CREATE ON SCHEMA public TO PUBLIC', 'REVOKE CREATE ON SCHEMA public FROM PUBLIC'],
      ['GRANT SELECT ON pg_catalog.pg_roles TO PUBLIC', 'REVOKE SELECT ON pg_catalog.pg_roles FROM PUBLIC'],
      [`CREATE FUNCTION information_schema.fixture_constant() RETURNS integer
        LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS 'SELECT 1'`,
        'DROP FUNCTION information_schema.fixture_constant()'],
      ['ALTER ROLE archon_app IN DATABASE archon_lite SET statement_timeout=0',
        'ALTER ROLE archon_app IN DATABASE archon_lite RESET statement_timeout'],
      ['GRANT archon_admin TO archon_app', 'REVOKE archon_admin FROM archon_app'],
      ['ALTER TABLE public.sessions RENAME status TO missing', 'ALTER TABLE public.sessions RENAME missing TO status'],
      ['ALTER TABLE public.audit_log SET UNLOGGED', 'ALTER TABLE public.audit_log SET LOGGED'],
      ['CREATE RULE discard AS ON INSERT TO public.audit_log DO INSTEAD NOTHING',
        'DROP RULE discard ON public.audit_log'],
      ['ALTER TABLE public.searchable_messages DISABLE TRIGGER ALL',
        'ALTER TABLE public.searchable_messages ENABLE TRIGGER ALL'],
    ] as const) {
      admin(change);
      expect(() => run('daemon', validate)).toThrow(/drift/);
      admin(undo);
      run('daemon', validate);
    }
    admin("UPDATE public.schema_migrations SET checksum=repeat('0',64)");
    expect(() => run('daemon', validate)).toThrow(/checksum/);
    expect(() => run('migrate', 'await storage.runMigrations(config)')).toThrow(/checksum/);
    expect(() => run('bootstrap', 'await storage.bootstrapRolesAndSchema(config)')).toThrow(/checksum/);
  });
});

it('A-05: rejects changed peer mappings and files corrected without a server reload', async () => {
  await withStorage(({ ident, writeIdent, reload, run }) => {
    const validate = 'await storage.validateMigrations(config)';
    const bootstrap = 'await storage.bootstrapRolesAndSchema(config)';
    expect(run('daemon', `
      import { withDatabase } from './src/storage/database.js';
      const pid = () => withDatabase(config, 'daemon', async client =>
        (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      console.log((await pid()) !== (await pid()));
    `)).toBe('true');
    expect(run('bootstrap', `
      import { withDatabase } from './src/storage/database.js';
      await withDatabase(config, 'bootstrap', async client => {
        await client.query('SELECT pg_reload_conf()');
        await client.query('SELECT pg_sleep(0.5)');
        const { rows } = await client.query('SELECT archon_guard.peer_policy_valid() AS valid');
        console.log(rows[0].valid);
      });
    `)).toBe('false');
    writeIdent(ident.replace('archon-migrator', 'missing-migrator'));
    reload();
    expect(() => run('daemon', validate)).toThrow(/peer policy drift/);
    writeIdent(ident);
    expect(() => run('bootstrap', bootstrap)).toThrow(/peer policy drift/);
    expect(() => run('daemon', validate)).toThrow(/peer policy drift/);
    reload();
    run('bootstrap', bootstrap);
    run('daemon', validate);
  });
});
