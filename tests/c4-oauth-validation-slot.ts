import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';

const probe = {
  token: 'synthetic', login: 'test-author', signal: new AbortController().signal, isCurrent: async () => true,
};
const validation = { ...probe, confirmSendIntent: async () => true };

test('validation without an intent callback never enters the runner; probe intent stays independent', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'c4-validation-ownership-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  let runs = 0;
  const slot = createOAuthValidationSlot(parent, async attempt => {
    runs++;
    assert.equal(attempt.confirmSendIntent, undefined);
    return { status: 'completed', retirement: 'confirmed' };
  });
  // Verify the runtime check too: structurally valid TypeScript callers cannot omit this field.
  assert.deepEqual(await Reflect.apply(slot.runValidation, undefined, [probe]), { status: 'unavailable' });
  assert.equal(runs, 0);
  assert.deepEqual(await slot.runProbe(validation), { status: 'completed', retirement: 'confirmed' });
  assert.equal(runs, 1);
  assert.deepEqual(await readdir(parent), []);
});

for (const path of ['runProbe', 'runValidation'] as const) {
  test(`${path} retains unsafe ownership across a new slot and fresh scratch`, async t => {
    const parent = await mkdtemp(join(tmpdir(), 'c4-validation-ownership-'));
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
    });
    const attempt = slot[path]({ ...validation, signal: writer.signal });
    await running.promise;
    writer.abort();
    await mkdir(fresh);
    let starts = 0;
    const reopened = createOAuthValidationSlot(parent, async () => {
      starts++;
      return { status: 'completed', retirement: 'confirmed' };
    });
    assert.deepEqual(await reopened.runProbe(probe), { status: 'fenced' });
    assert.deepEqual(await reopened.runValidation(validation), { status: 'fenced' });
    retired.resolve();
    assert.deepEqual(await attempt, { status: 'retirement-unconfirmed' });
    assert.deepEqual(await reopened.runProbe(probe), { status: 'fenced' });
    assert.deepEqual(await reopened.runValidation(validation), { status: 'fenced' });
    assert.equal(starts, 0);
    assert.deepEqual(await readdir(original), ['copilot-access-attempt']);
    assert.deepEqual(await readdir(fresh), []);
  });
}
