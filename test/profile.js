import { chromium } from 'playwright-core';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

// Native background navigation starts before Playwright attaches to the tab.
// Intercept at the browser, not in the document or on a particular page.
export async function protectNative(context, origin, key, traffic = {}) {
  const session = await context.browser().newBrowserCDPSession();
  session.on('Fetch.requestPaused', ({ requestId, request, responseStatusCode }) => {
    if (new URL(request.url).origin !== origin) {
      return session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    }
    const post = request.method === 'POST' && request.url === origin + '/runs';
    if (post && !responseStatusCode) traffic.posts++;
    if ((post && (traffic.cut === 'before' || (traffic.cut === 'after' && responseStatusCode === 202))) ||
        (traffic.offline && request.url.startsWith(origin + '/acceptance/'))) {
      if (post) traffic.cut = null;
      return session.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
    }
    if (responseStatusCode) return session.send('Fetch.continueRequest', { requestId });
    const headers = Object.entries(request.headers).map(([name, value]) => ({ name, value }));
    headers.push({ name: 'X-C2-Key', value: key });
    return session.send('Fetch.continueRequest', { requestId, headers, interceptResponse: post && traffic.cut === 'after' });
  });
  await session.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}

// Edge's browser-managed background tabs bypass Playwright routing on the
// first request. Keep modified link clicks in the routed page context.
export function routedTabs(context) {
  return context.addInitScript(() => {
    function open(event) {
      if (event.button !== 1 && !(event.button === 0 && (event.ctrlKey || event.metaKey))) return;
      const link = event.target.closest('nav a');
      if (!link || link.origin !== location.origin) return;
      event.preventDefault();
      window.open(link.href, '_blank', 'noopener');
    }
    document.addEventListener('auxclick', open);
    document.addEventListener('click', open);
  });
}

export async function withEdge(run, pin, headless = true) {
  assert.match(pin, /^[A-Za-z0-9+/]{43}=$/);
  const root = mkdtempSync(join(tmpdir(), 'c2-edge-'));
  let context;
  async function launch() {
    context = await chromium.launchPersistentContext(root, {
      channel: 'msedge', headless, serviceWorkers: 'block', args: [`--ignore-certificate-errors-spki-list=${pin}`]
    });
    const page = context.pages()[0];
    await page.goto('edge://version');
    const profile = await page.locator('#profile_path').filter({ hasText: root }).innerText({ timeout: 10000 });
    assert.equal(realpathSync(profile), realpathSync(join(root, 'Default')));
    await page.goto('about:blank');
    await page.setContent('<title>Disposable</title>');
    assert.equal(await page.title(), 'Disposable');
    return { context, page };
  }
  try {
    assert.deepEqual(readdirSync(root), []);
    const { page } = await launch();
    await run(context, page, async disconnected => {
      const browser = context.browser();
      await context.close();
      assert.ok(!browser.isConnected());
      await disconnected();
      return launch();
    });
  } finally {
    try { await context?.close(); }
    finally {
      rmSync(root, { recursive: true, maxRetries: 10 });
      assert.ok(!existsSync(root));
    }
  }
}
