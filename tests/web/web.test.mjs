import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { handleWebRequest } from '../../dist/web/server.js';

async function withServer(check) {
  const server = createServer(handleWebRequest);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await check(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('serves only the signed-out page and local assets, with safe response headers', async () => {
  await withServer(async base => {
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    const html = await page.text();
    assert.match(html, /<title>Archon-Lite<\/title>/);
    assert.match(html, /<h1[^>]*>Sessions<\/h1>/);
    assert.match(html, /Sign in with GitHub/);
    assert.equal((html.match(/Sign in with GitHub/g) ?? []).length, 1);
    assert.match(html, /href="\/auth\/github"/);
    assert.match(html, /type="checkbox" id="sidebar-toggle"/);
    assert.match(html, /for="sidebar-toggle"/);
    assert.doesNotMatch(html, /(?:Google|Microsoft|password|Sign out)/i);
    assert.doesNotMatch(html, /(?:https?:)?\/\/(?!127)/);

    const css = await fetch(`${base}/assets/site.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const styles = await css.text();
    assert.match(styles, /prefers-color-scheme:\s*dark/);
    const mobile = styles.split('@media (max-width:650px)')[1].split('@media')[0];
    assert.match(mobile, /\.rail\{display:none(?:;[^}]*)?\}/);
    assert.match(mobile, /\.shell\{flex-direction:column\}/);
    assert.match(mobile, /\.sidebar-toggle:checked~\.rail\{display:flex;position:static/);
    for (const path of ['/sessions/a/b', '/healthz', '/assets/../package.json', '/assets/missing.css']) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 404, path);
      assert.doesNotMatch(await response.text(), /(?:postgres|docker|stack|secret)/i);
    }
    for (const path of ['/sessions', '/sessions/a/tasks']) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 405, path);
      assert.equal(response.headers.get('allow'), 'POST');
    }
    const signedOut = await fetch(`${base}/sessions/00000000-0000-4000-8000-000000000000`, { redirect: 'manual' });
    assert.equal(signedOut.status, 303);
    assert.equal(signedOut.headers.get('location'), '/');
    const post = await fetch(`${base}/`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
  });
});

test('health is generic and does not expose PostgreSQL or operational state', async () => {
  await withServer(async base => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const head = await fetch(base, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    const assetHead = await fetch(`${base}/assets/site.css`, { method: 'HEAD' });
    assert.equal(assetHead.status, 200);
    assert.match(assetHead.headers.get('content-type'), /text\/css/);
    assert.equal(await assetHead.text(), '');
  });
});
