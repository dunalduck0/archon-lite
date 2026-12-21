import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore } from '../src/server/oauth-validation-store.ts';
import { disposablePostgres } from './c4-postgres.ts';

let db: Awaited<ReturnType<typeof disposablePostgres>>;
let owner: Awaited<ReturnType<typeof openOAuthGrantStore>>;
let store: ReturnType<typeof createOAuthValidationStore>;
let root: string;
before(async () => {
  db = await disposablePostgres();
  root = dirname(db.settingsFile);
  const key = randomBytes(32);
  const keyFile = join(root, 'key');
  await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
  const result = spawnSync(process.execPath, ['src/server/oauth-provision.ts'], {
    timeout: 12_000, encoding: 'utf8',
    env: { ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile },
  });
  assert.deepEqual([result.status, result.stdout, result.stderr], [0, 'Private OAuth provision confirmed.\n', '']);
  owner = await openOAuthGrantStore(db.settings, key);
  store = createOAuthValidationStore(owner);
});
after(async () => {
  try { await owner?.close(); } finally { await db?.close(); }
});

const probe = {
  token: 'synthetic', login: 'test-author', signal: new AbortController().signal, isCurrent: async () => true,
};
const validation = { ...probe, confirmSendIntent: async () => true };
const finish = async () => true;

test('validation without an intent callback never enters the runner; probe intent stays independent', async t => {
  const parent = await mkdtemp(join(root, 'c4-validation-ownership-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  let runs = 0;
  const slot = createOAuthValidationSlot(parent, async attempt => {
    runs++;
    assert.equal(attempt.confirmSendIntent, undefined);
    return { status: 'completed', retirement: 'confirmed' };
  }, store);
  // Verify the runtime check too: structurally valid TypeScript callers cannot omit this field.
  assert.deepEqual(await Reflect.apply(slot.runValidation, undefined, [probe, finish]), { status: 'unavailable' });
  assert.deepEqual(await Reflect.apply(slot.runValidation, undefined, [validation]), { status: 'unavailable' });
  assert.equal(runs, 0);
  assert.deepEqual(await slot.runProbe(validation), { status: 'completed', retirement: 'confirmed' });
  assert.equal(runs, 1);
  assert.deepEqual(await readdir(parent), []);
});

for (const path of ['runProbe', 'runValidation'] as const) {
  test(`${path} retains unsafe ownership across a new slot and fresh scratch`, async t => {
    const parent = await mkdtemp(join(root, 'c4-validation-ownership-'));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const original = join(parent, 'original');
    const fresh = join(parent, 'fresh');
    await mkdir(join(original, 'copilot-access-attempt'), { recursive: true });
    const retired = Promise.withResolvers<void>();
    const running = Promise.withResolvers<void>();
    const writer = new AbortController();
    const slot = createOAuthValidationSlot(parent, async ({ signal }) => {
      assert.ok((await readdir(parent)).includes('copilot-access-ownership'));
      running.resolve();
      await retired.promise;
      assert.ok(signal.aborted, 'writer/authority was lost, not proof of retirement');
      return { status: 'retirement-unconfirmed' };
    }, store);
    const input = { ...validation, signal: writer.signal };
    const attempt = path === 'runProbe' ? slot.runProbe(input) : slot.runValidation(input, finish);
    await running.promise;
    writer.abort();
    await mkdir(fresh);
    let starts = 0;
    const reopened = createOAuthValidationSlot(parent, async () => {
      starts++;
      return { status: 'completed', retirement: 'confirmed' };
    }, store);
    assert.deepEqual(await reopened.runProbe(probe), { status: 'fenced' });
    assert.deepEqual(await reopened.runValidation(validation, finish), { status: 'fenced' });
    retired.resolve();
    assert.deepEqual(await attempt, { status: 'retirement-unconfirmed' });
    assert.deepEqual(await reopened.runProbe(probe), { status: 'fenced' });
    assert.deepEqual(await reopened.runValidation(validation, finish), { status: 'fenced' });
    assert.equal(starts, 0);
    assert.deepEqual(await readdir(original), ['copilot-access-attempt']);
    assert.deepEqual(await readdir(fresh), []);
  });
}
