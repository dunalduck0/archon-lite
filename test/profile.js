import { chromium } from 'playwright-core';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

export async function withEdge(run, pin) {
  assert.match(pin, /^[A-Za-z0-9+/]{43}=$/);
  const root = mkdtempSync(join(tmpdir(), 'c2-edge-'));
  let context;
  try {
    assert.deepEqual(readdirSync(root), []);
    context = await chromium.launchPersistentContext(root, {
      channel: 'msedge', headless: true, args: [`--ignore-certificate-errors-spki-list=${pin}`]
    });
    const page = context.pages()[0];
    await page.goto('edge://version');
    const profile = await page.locator('#profile_path').filter({ hasText: root }).innerText({ timeout: 10000 });
    assert.equal(realpathSync(profile), realpathSync(join(root, 'Default')));
    await page.goto('about:blank');
    await page.setContent('<title>Disposable</title>');
    assert.equal(await page.title(), 'Disposable');
    await run(context, page);
  } finally {
    try { await context?.close(); }
    finally {
      rmSync(root, { recursive: true, maxRetries: 10 });
      assert.ok(!existsSync(root));
    }
  }
}
