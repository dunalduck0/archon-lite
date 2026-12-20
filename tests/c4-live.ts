import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserSetupFailure, interruption, withBrowser } from './c4-browser-fixture.ts';

const run = interruption();
let stage = 'startup';
try {
  await withBrowser(run.signal, async ({ origin, context, root, version }) => {
    const previousTemp = process.env.TEMP;
    const previousTmp = process.env.TMP;
    process.env.TEMP = root;
    process.env.TMP = root;
    try {
      const page = context.pages()[0];
      await page.goto(origin);
      await page.getByText('Ready', { exact: true }).waitFor();
      const marker = `c4-${randomBytes(12).toString('hex')}`;
      async function send(text: string, position: number, expected: string) {
        await page.getByLabel('Message').fill(text);
        await page.getByRole('button', { name: 'Send' }).click();
        await page.getByRole('button', { name: 'Send' }).waitFor();
        const reply = page.locator('#messages li').nth(position);
        const state = page.locator('#status');
        await reply.or(state.filter({ hasText: /unavailable|timed out|could not/ })).first().waitFor({ timeout: 65_000 });
        const textContent = await state.textContent();
        if (textContent?.includes('unavailable')) throw new Error('model unavailable');
        assert.equal(await reply.locator('pre').textContent({ timeout: 2_000 }), expected);
      }
      stage = 'first synthetic reply';
      await send(`Remember this synthetic label for the next turn: ${marker}. Reply with only the label, nothing else.`, 1, marker);
      console.log(`CLI 1.0.129 / SDK 2.0.13-preview.3 / headless Edge ${version}: complete synthetic first reply passed.`);
      stage = 'contextual follow-up';
      await send('Use the synthetic label I asked you to remember. Reply with only that label again.', 3, marker);
      console.log('Contextual synthetic follow-up passed without repeating the label in the prompt.');
      stage = 'local retention observation';
      const owned = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.startsWith('c4-model-'));
      assert.equal(owned.length, 1);
      const base = join(root, owned[0].name);
      const eventLogs = (await readdir(base, { recursive: true })).filter(file => file.endsWith('.jsonl'));
      let persisted = false;
      for (const file of eventLogs) {
        if ((await readFile(join(base, file), 'utf8')).includes(marker)) persisted = true;
      }
      console.log(`Disposable local event log contained synthetic conversation content: ${persisted ? 'yes' : 'not observed'}. Service retention not verified.`);
    } finally {
      if (previousTemp === undefined) delete process.env.TEMP; else process.env.TEMP = previousTemp;
      if (previousTmp === undefined) delete process.env.TMP; else process.env.TMP = previousTmp;
    }
  });
} catch (error) {
  const category = error instanceof BrowserSetupFailure ? error.message :
    error instanceof Error && error.message === 'model unavailable' ? 'model unavailable' :
    error instanceof assert.AssertionError ? 'unexpected result' : 'runner unavailable';
  console.error(`Live acceptance failed at ${stage} (${category}).`);
  process.exitCode = 1;
} finally {
  run.dispose();
}
