import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { oauthMemoryCatalog, requireOAuthMemory } from '../src/conversation/note-store.ts';
import { requireOAuthArtifacts } from '../src/conversation/oauth-artifact-store.ts';
import { acquireWriter } from '../src/conversation/snapshot-store.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';
import { postgresAckFault } from './c4-postgres-ack.ts';

const installer = 'src/server/oauth-provision.ts';
const confirmed = 'Private OAuth artifact installation confirmed.\n';
const refused = 'Private OAuth provision could not be confirmed.\n';
const flag = '--install-artifacts';
const query = promisify(execFile);

test('explicit offline artifact installation commits empty private storage only once', { timeout: 90_000 }, async () => {
  const db = await disposablePostgres();
  try {
    const key = join(dirname(db.settingsFile), 'artifact-test.key');
    await writeFile(key, randomBytes(32), { flag: 'wx', mode: 0o600 });
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: key };
    const provision = (args: string[], selected = key) => spawnSync(process.execPath, [installer, ...args], {
      env: { ...env, C4_OAUTH_KEY_FILE: selected }, encoding: 'utf8', timeout: 12_000,
    });
    const refuse = (selected?: string) => {
      const failed = provision([flag], selected);
      assert.equal(failed.status, 1);
      assert.equal(failed.stdout, '');
      assert.equal(failed.stderr, refused);
    };
    for (const args of [[], ['--upgrade-pending'], ['--upgrade-controls'], ['--install-memory']]) {
      const step = provision(args);
      assert.equal(step.status, 0, 'frozen pre-artifact provision must succeed');
      assert.equal(step.stderr, '');
    }
    const absent = () => sql(db.settings, async client => (await client.query(
      "SELECT to_regnamespace('c4_oauth_artifacts') IS NULL AS absent")).rows[0].absent);
    assert.equal(await absent(), true);
    refuse(); // Memory v1 is not an eligible baseline.
    assert.equal(provision(['--upgrade-memory']).status, 0);
    const wrongKey = join(dirname(key), 'fixture-wrong.key');
    await writeFile(wrongKey, randomBytes(32), { flag: 'wx', mode: 0o600 });
    refuse(wrongKey);
    const writer = await acquireWriter(db.settings);
    try { refuse(); } finally { await writer.close(); }
    const admin = (statement: string) => sql(db.settings, client => client.query(statement));
    await admin("INSERT INTO public.c4_membership VALUES (1, 'github-42')");
    try { refuse(); } finally { await admin("DELETE FROM public.c4_membership WHERE actor = 'github-42'"); }
    await admin('CREATE SCHEMA c4_oauth_artifacts');
    try { refuse(); } finally { await admin('DROP SCHEMA c4_oauth_artifacts'); }
    await admin('CREATE TABLE public.c4_artifact (id text)');
    try { refuse(); } finally { await admin('DROP TABLE public.c4_artifact'); }
    assert.equal(await absent(), true);
    const catalog = () => sql(db.settings, async client => {
      await client.query('SET search_path = pg_catalog');
      return Promise.all([oauthMemoryCatalog(client, 'public'), oauthMemoryCatalog(client, 'c4_oauth_memory')]);
    });
    const original = { workspace: await inspectWorkspace(db.settings), catalog: await catalog() };
    const installed = provision([flag]);
    assert.equal(installed.status, 0, 'valid post-controls, upgraded Memory must accept the explicit artifact install');
    assert.equal(installed.stdout, confirmed);
    assert.equal(installed.stderr, '');
    assert.equal(await absent(), false);
    refuse();
    assert.deepEqual({ workspace: await inspectWorkspace(db.settings), catalog: await catalog() }, original);
    await sql(db.settings, async client => {
      await client.query('SET search_path = pg_catalog');
      await requireOAuthArtifacts(client);
      const { rows } = await client.query(`SELECT (SELECT count(*)::int FROM c4_oauth_artifacts.c4_artifact) AS rows,
        last_value, is_called FROM c4_oauth_artifacts.c4_artifact_ordinal_seq`);
      assert.deepEqual(rows, [{ rows: 0, last_value: '1', is_called: false }]);
      for (const tamper of [
        'GRANT SELECT ON c4_oauth_artifacts.c4_artifact TO PUBLIC',
        'CREATE POLICY fixture ON c4_oauth_artifacts.c4_artifact USING (true)',
        'CREATE RULE fixture AS ON UPDATE TO c4_oauth_artifacts.c4_artifact DO INSTEAD NOTHING',
        "COMMENT ON SCHEMA c4_oauth_artifacts IS 'copied marker'",
        'ALTER INDEX c4_oauth_artifacts.c4_artifact_session_order RENAME TO fixture',
      ]) {
        await client.query('BEGIN');
        try {
          await client.query(tamper);
          await assert.rejects(requireOAuthArtifacts(client));
          assert.equal(await requireOAuthMemory(client, 2), 2);
        } finally { await client.query('ROLLBACK'); }
      }
    });
    const reads = await openOAuthWorkspaceReads(db.settings);
    assert.equal((await reads.list('github-51274745'))?.length, 1);

    // Drop only the fixture's private schema, then withhold COMMIT's wire acknowledgment once.
    await admin('DROP SCHEMA c4_oauth_artifacts CASCADE');
    const proxy = await postgresAckFault(db.settings.port);
    try {
      const settings = join(dirname(key), 'fault-db.json');
      await writeFile(settings, JSON.stringify({ ...db.settings, port: proxy.port }), { flag: 'wx', mode: 0o600 });
      proxy.arm('COMMIT');
      await assert.rejects(query(process.execPath, [installer, flag], {
        env: { ...env, C4_DATABASE_FILE: settings }, encoding: 'utf8', timeout: 12_000,
      }), { code: 1, stdout: '', stderr: refused });
      assert.equal(proxy.drops(), 1);
      assert.equal(await absent(), false, 'a lost acknowledgment can hide a committed installation');
    } finally { await proxy.close(); }
  } finally {
    await db.close();
  }
});
