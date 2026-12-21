import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = () => readFile('web/assets/theme.js', 'utf8');
const html = name => readFile(`web/${name}.html`, 'utf8');
function browser({ stored, dark = false, storageFails = false } = {}) {
  const attrs = {};
  const listeners = new Map();
  const mediaListeners = new Set();
  const values = new Map(stored === undefined ? [] : [['archon-theme', stored]]);
  const document = {
    documentElement: { setAttribute(key, value) { attrs[key] = value; } },
    addEventListener(name, callback) { listeners.set(name, callback); },
    querySelectorAll() { return []; }
  };
  const media = { matches: dark, addEventListener(name, callback) { if (name === 'change') mediaListeners.add(callback); } };
  const window = {
    addEventListener(name, callback) { listeners.set(name, callback); },
    matchMedia(query) { assert.equal(query, '(prefers-color-scheme: dark)'); return media; },
    localStorage: { getItem(key) { if (storageFails) throw new Error('blocked'); return values.get(key) ?? null; }, setItem(key, value) { if (storageFails) throw new Error('blocked'); values.set(key, value); } }
  };
  return { attrs, values, window, document, media, async start() { runInNewContext(await source(), { window, document }); }, event(name, data) { listeners.get(name)?.(data); }, os(value) { media.matches = value; for (const callback of mediaListeners) callback({ matches: value }); } };
}

test('M-26 theme synchronizes system, tabs and invalid storage without an early flash', async () => {
  const page = browser({ dark: true });
  await page.start();
  assert.equal(page.attrs['data-theme'], 'dark');
  assert.equal(page.window.ArchonTheme.preference(), 'system');
  page.os(false); assert.equal(page.attrs['data-theme'], 'light');
  page.window.ArchonTheme.set('dark');
  assert.equal(page.values.get('archon-theme'), 'dark');
  page.os(true); page.os(false); assert.equal(page.attrs['data-theme'], 'dark');
  page.event('storage', { key: 'archon-theme', newValue: 'light' });
  assert.equal(page.attrs['data-theme'], 'light');
  page.event('storage', { key: 'irrelevant', newValue: 'dark' });
  assert.equal(page.attrs['data-theme'], 'light');
  page.event('storage', { key: 'archon-theme', newValue: 'invalid' });
  assert.equal(page.window.ArchonTheme.preference(), 'system');
  assert.equal(page.attrs['data-theme'], 'light');
  page.os(true); assert.equal(page.attrs['data-theme'], 'dark');
  page.event('storage', { key: null });
  assert.equal(page.window.ArchonTheme.preference(), 'system');
  assert.equal(page.attrs['data-theme'], 'dark');
  for (const stored of ['light', 'dark', 'invalid']) {
    const second = browser({ stored, dark: true }); await second.start();
    assert.equal(second.attrs['data-theme'], stored === 'light' ? 'light' : 'dark');
    assert.equal(second.window.ArchonTheme.preference(), ['light', 'dark'].includes(stored) ? stored : 'system');
  }
  const unavailable = browser({ storageFails: true, dark: true });
  await unavailable.start();
  assert.equal(unavailable.attrs['data-theme'], 'dark');
  unavailable.window.ArchonTheme.set('light');
  assert.equal(unavailable.attrs['data-theme'], 'light');
});

test('M-26 sign-in and protected HTML load the parser-blocking theme before styles and expose choices', async () => {
  for (const name of ['index', 'signin', 'denied']) {
    const value = await html(name);
    assert.match(value, /<script src="\/assets\/theme\.js"><\/script>/);
    assert.ok(value.indexOf('/assets/theme.js') < value.indexOf('/assets/style.css'));
    assert.ok(value.indexOf('/assets/theme.js') < value.indexOf('<body'));
    if (name !== 'denied') {
      assert.match(value, /data-theme-choice="system"/);
      assert.match(value, /data-theme-choice="light"/);
      assert.match(value, /data-theme-choice="dark"/);
    }
    assert.match(value, /id="rail"/);
    assert.match(value, /id="rail-toggle"/);
    assert.match(value, /aria-controls="rail"/);
  }
  const css = await readFile('web/assets/style.css', 'utf8');
  assert.match(css, /:root\[data-theme=light\]/);
  assert.match(css, /:root\[data-theme=dark\]/);
  assert.doesNotMatch(css, /@import|url\(/);
});

test('M-27 rail and SDK Files UI use ordinary routes, accessible controls and stored PR indicators', async () => {
  const app = await readFile('web/app.js', 'utf8');
  const index = await html('index');
  assert.match(index, /id="rail"/);
  assert.match(index, /id="rail-toggle"/);
  assert.match(index, /aria-controls="rail"/);
  assert.match(app, /import\s*\{[^}]*renderFiles[^}]*renderFile[^}]*fileAPI[^}]*\}\s*from '\.\/assets\/files\.js'/);
  assert.match(app, /dataset\.participant/);
  assert.match(app, /dataset\.sessionState/);
  assert.match(app, /dataset\.prStatus/);
  assert.match(app, /\/api\/sessions\/\$\{[^}]+\}\/pull-requests/);
  assert.match(app, /aria-expanded/);
  assert.match(app, /Preview/);
  assert.match(app, /Code/);
  assert.match(app, /target = '_blank'/);
});

test('M-33 discovery exposes Waiting and Blocked with URL-backed filters and separate machine states', async () => {
  const app = await readFile('web/app.js', 'utf8');
  assert.match(app, /\['waiting', 'Waiting'\]/);
  assert.match(app, /\['blocked', 'Blocked'\]/);
  assert.match(app, /function stateLabel/);
  assert.match(app, /dataset\.runState = run\.state/);
  assert.match(app, /dataset\.sessionState = session\.status \|\| 'empty'/);
  assert.match(app, /selected\.split\(','\)/);
});

test('M-34 discovery exposes a labeled repository input in URL-backed home filters', async () => {
  const app = await readFile('web/app.js', 'utf8');
  assert.match(app, /const homeKeys = \[[^\n]*'repository'/);
  assert.match(app, /\[\['repository', 'Repository'\]/);
  assert.match(app, /input\.name = id/);
});
