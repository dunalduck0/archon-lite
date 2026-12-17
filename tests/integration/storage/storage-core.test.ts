import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from '../../../src/storage/index.js';
import { cluster } from './fixture.js';

let db: Awaited<ReturnType<typeof cluster>>;
beforeAll(async () => {
  db = await cluster();
});
afterAll(async () => { await db?.dispose(); });

it('rejects migration checksum and privilege drift', async () => {
  const admin = await db.connect();
  await runMigrations(db.config);
  const checksum = (await admin.query('SELECT checksum FROM schema_migrations')).rows[0].checksum;
  await admin.query(`UPDATE schema_migrations SET checksum=repeat('0',64)`);
  await expect(runMigrations(db.config)).rejects.toThrow(/checksum/i);
  await admin.query('UPDATE schema_migrations SET checksum=$1', [checksum]);
  await admin.query('GRANT SELECT ON user_credentials TO PUBLIC');
  await expect(runMigrations(db.config)).rejects.toThrow(/privilege/i);
  await admin.query('REVOKE SELECT ON user_credentials FROM PUBLIC');
  await admin.query('ALTER ROLE archon_search_mcp_ro SET work_mem TO DEFAULT');
  await expect(runMigrations(db.config)).rejects.toThrow(/privilege/i);
  await admin.query("ALTER ROLE archon_search_mcp_ro SET work_mem='4MB'");
});
