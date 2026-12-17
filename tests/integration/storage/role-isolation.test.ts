import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ConfigError } from '../../../src/shared/index.js';
import { runMigrations } from '../../../src/storage/index.js';
import { cluster, docker, roles } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
beforeAll(async () => {
  db = await cluster();
});
afterAll(async () => { await db?.dispose(); });

it('A-05: all four SCRAM roles lack admin access and privileged role dumps', async () => {
  const admin = await db.connect();
  expect((await admin.query(`SELECT count(*)::int AS n FROM pg_authid
    WHERE rolname=ANY($1) AND rolpassword LIKE 'SCRAM-SHA-256$%'`, [roles])).rows[0].n).toBe(4);
  for (const role of roles) {
    await expect(db.connect(role, randomBytes(16).toString('hex'))).rejects.toMatchObject({ code: '28P01' });
    const c = await db.connect(role);
    await expect(c.query('SET ROLE archon_admin')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('SET ROLE archon_owner')).rejects.toMatchObject({ code: '42501' });
    await expect(db.connect(role, undefined, 'template1')).rejects.toMatchObject({ code: '42501' });
    await c.query('SET default_transaction_read_only=off');
    for (const table of ['audit_log', 'memory_revisions']) {
      for (const stmt of [`DELETE FROM ${table}`, `UPDATE ${table} SET created_at=now()`, `TRUNCATE ${table}`]) {
        await expect(c.query(stmt)).rejects.toMatchObject({ code: '42501' });
      }
    }
    await expect(c.query('SELECT * FROM pg_authid')).rejects.toMatchObject({ code: '42501' });
    const dump = spawnSync('docker', ['exec', '-i', db.name, 'sh', '-ec',
      `umask 077; export PGPASSFILE=$(mktemp /dev/shm/pass.XXXXXX); trap 'rm "$PGPASSFILE"' EXIT
       cat >"$PGPASSFILE"; pg_dumpall --roles-only -h 127.0.0.1 -U "$1"`, 'dump', role],
    { input: `*:*:*:${role}:${db.runtime[role].password}\n`, encoding: 'utf8' });
    expect(dump.status).not.toBe(0);
    expect(dump.stderr).toMatch(/permission denied.*pg_authid/i);
  }
});

it('A-05: TLS checks hostname even with a trusted CA, no maintenance passwords in Docker or logs', async () => {
  const postgres = { ...db.config.postgres, sslMode: 'verify-full' as const, sslRootCert: db.cert };
  await expect(runMigrations({ ...db.config, postgres })).rejects.toThrow(/hostname/i);
  await expect(runMigrations({ ...db.config, postgres: { ...postgres, sslRootCert: undefined } })).rejects.toBeInstanceOf(ConfigError);
  for (const command of ['inspect', 'logs']) {
    const output = docker([command, db.name]);
    expect(output.includes(db.admin.password)).toBe(false);
  }
});
