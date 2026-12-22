import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { createWebHandler } from '../../dist/web/server.js';
import { listen } from '../identity/helpers.mjs';

const code = 'ABCD-0001';
const copyKey = 'archon-lite-device-copy';
const themeKey = 'archon-lite-theme';

async function pages(t) {
  const identity = {
    beginSignIn: async () => ({ browserToken: 'A'.repeat(43), maxAge: 900 }),
    continueSignIn: async () => ({ status: 'pending', userCode: code, verificationUri: 'https://github.com/login/device', refreshSeconds: 5 }),
    authenticate: async () => null
  };
  const base = await listen(t, createWebHandler(() => identity));
  return { base, get: async path => fetch(`${base}${path}`, path === '/auth/github/device' ? { headers: { cookie: `__Host-archon_signin=${'A'.repeat(43)}` } } : {}) };
}

function browser(storage = new Map(), options = {}) {
  const listeners = new Map();
  const mediaListeners = new Set();
  const elements = new Map();
  let osDark = options.dark ?? false;
  let clipboard = options.clipboard ?? 'available';
  let inFlight = 0;
  const attempts = [];
  const selections = [];
  const clipboardContents = [];
  const document = {
    readyState: 'loading',
    documentElement: { dataset: {}, setAttribute(name, value) { this.dataset[name.slice(5)] = value; } },
    addEventListener(name, handler) { listeners.set(name, handler); },
    querySelectorAll(selector) { return selector === '[data-theme-choice]' ? (elements.get('choices') ?? []) : []; },
    querySelector(selector) { return elements.get(selector) ?? null; },
    getSelection() { return { removeAllRanges() {}, addRange(range) { selections.push(range); } }; },
    createRange() { return { selectNodeContents(node) { this.node = node; } }; }
  };
  const matchMedia = () => ({
    get matches() { return osDark; },
    addEventListener(name, handler) { if (name === 'change') mediaListeners.add(handler); }
  });
  const localStorage = {
    getItem(key) { if (options.storageBlocked) throw Error('storage denied'); return storage.get(key) ?? null; },
    setItem(key, value) { if (options.storageBlocked) throw Error('storage denied'); storage.set(key, value); }
  };
  const sessionData = options.sessionStorage ?? new Map();
  const sessionStorage = {
    getItem(key) { if (options.sessionBlocked) throw Error('session storage denied'); return sessionData.get(key) ?? null; },
    setItem(key, value) { if (options.sessionBlocked) throw Error('session storage denied'); sessionData.set(key, value); }
  };
  const tabName = options.tabName ?? { value: '' };
  const navigator = options.noClipboard ? {} : { clipboard: {
    writeText(value) {
      attempts.push(value);
      if (clipboard === 'pending') return new Promise(resolve => { inFlight = () => { clipboardContents.push(value); resolve(); }; });
      if (clipboard === 'denied') return Promise.reject(Error('denied'));
      clipboardContents.push(value);
      return Promise.resolve();
    }
  } };
  const window = {
    localStorage, sessionStorage, matchMedia, navigator, document,
    get name() { return tabName.value; },
    set name(value) { tabName.value = value; },
    addEventListener(name, handler) { listeners.set(name, handler); }
  };
  const context = vm.createContext({ window, document, navigator, Promise });
  function control(value = 'system') {
    const handlers = new Map();
    const element = { value, addEventListener(name, handler) { handlers.set(name, handler); }, event(name) { return handlers.get(name)?.(); } };
    return element;
  }
  function element(selector) {
    const handlers = new Map();
    const item = { textContent: '', dataset: {}, focus() {}, addEventListener(name, handler) { handlers.set(name, handler); }, event(name) { return handlers.get(name)?.({}); } };
    elements.set(selector, item);
    return item;
  }
  return {
    document, window, attempts, selections, clipboardContents, elements,
    run(script) { vm.runInContext(script, context); },
    ready() { document.readyState = 'complete'; listeners.get('DOMContentLoaded')?.(); },
    storage(key, value) { listeners.get('storage')?.({ key, newValue: value }); },
    setDark(value) { osDark = value; for (const handler of mediaListeners) handler(); },
    setClipboard(value) { clipboard = value; },
    settle() { inFlight(); },
    choice: control,
    element
  };
}

function deviceControls(tab, flow = 'a'.repeat(64)) {
  const copy = tab.element('[data-copy-code]');
  const open = tab.element('[data-open-github]');
  const status = tab.element('[data-copy-status]');
  const codeElement = tab.element('[data-device-code]');
  codeElement.textContent = code;
  codeElement.dataset.flow = flow;
  return { copy, open, status, codeElement };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

async function scriptAt(get) {
  const response = await get('/assets/site.js');
  assert.equal(response.status, 200, 'the same-origin browser script must exist');
  return response.text();
}

test('Web serves a same-origin script and exposes theme and device controls without weakening page security', async t => {
  const { get } = await pages(t);
  const home = await get('/');
  const html = await home.text();
  assert.match(html, /<script src="\/assets\/site\.js"><\/script>\s*<link rel="stylesheet"/);
  assert.match(html, /<select[^>]+data-theme-choice[^>]*>/);
  assert.match(html, /<option value="system" selected>System<\/option>/);
  assert.match(html, /<option value="light">Light<\/option>/);
  assert.match(html, /<option value="dark">Dark<\/option>/);
  assert.doesNotMatch(html, /<script(?! src=)/);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'(?:;|$)/);
  assert.match(home.headers.get('content-security-policy'), /form-action 'self'/);
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const css = await (await get('/assets/site.css')).text();
  assert.match(css, /:root\[data-theme=dark\]/);
  assert.match(css, /:root\[data-theme=light\]/);
  assert.match(css, /prefers-color-scheme:\s*dark/);
  assert.match(css, /:root:not\(\[data-theme=light\]\):not\(\[data-theme=dark\]\)\{color-scheme:dark/);

  const pending = await get('/auth/github/device');
  const page = await pending.text();
  assert.match(page, /data-device-code data-flow="[a-f0-9]{64}"/);
  assert.match(page, /<button type="button" data-copy-code>Copy code<\/button>/);
  assert.match(page, /<a[^>]+data-open-github[^>]+href="https:\/\/github\.com\/login\/device"[^>]+target="_blank" rel="noopener noreferrer"/);
  assert.match(page, /<meta http-equiv="refresh" content="5">/);
  assert.match(page, /<code class="user-code" data-device-code data-flow="[a-f0-9]{64}" tabindex="0">ABCD-0001<\/code>/);
  assert.doesNotMatch(page, /<script(?! src=)/);
  assert.match(pending.headers.get('content-security-policy'), /script-src 'self'/);

  const asset = await get('/assets/site.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /(?:text|application)\/javascript/);
  assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
  assert.match(asset.headers.get('cache-control'), /no-store/);
  assert.equal((await get('/assets/missing.js')).status, 404);
});

test('theme defaults to System, remembers explicit choices across tabs, follows OS changes and rejects bad storage', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const storage = new Map();
  const first = browser(storage, { dark: true });
  const second = browser(storage, { dark: true });
  const firstChoice = first.choice();
  const secondChoice = second.choice();
  first.elements.set('choices', [firstChoice]);
  second.elements.set('choices', [secondChoice]);
  first.run(script);
  second.run(script);
  assert.equal(first.document.documentElement.dataset.theme, 'system');
  assert.equal(second.document.documentElement.dataset.theme, 'system');
  first.ready(); second.ready();
  assert.equal(firstChoice.value, 'system');
  firstChoice.value = 'light';
  firstChoice.event('change');
  assert.equal(storage.get(themeKey), 'light');
  assert.equal(first.document.documentElement.dataset.theme, 'light');
  second.storage(themeKey, 'light');
  assert.equal(secondChoice.value, 'light');
  assert.equal(second.document.documentElement.dataset.theme, 'light');
  first.setDark(false); second.setDark(false);
  assert.equal(first.document.documentElement.dataset.theme, 'light');
  assert.equal(second.document.documentElement.dataset.theme, 'light');
  const reloaded = browser(storage);
  reloaded.run(script);
  assert.equal(reloaded.document.documentElement.dataset.theme, 'light');
  firstChoice.value = 'dark';
  firstChoice.event('change');
  second.storage(themeKey, 'dark');
  assert.equal(second.document.documentElement.dataset.theme, 'dark');
  firstChoice.value = 'system';
  firstChoice.event('change');
  second.storage(themeKey, 'system');
  assert.equal(second.document.documentElement.dataset.theme, 'system');
  second.setDark(true);
  assert.equal(second.document.documentElement.dataset.theme, 'system');
  assert.equal(first.document.documentElement.dataset.theme, 'system');
  first.storage(themeKey, 'invalid');
  assert.equal(first.document.documentElement.dataset.theme, 'system');
  assert.equal(firstChoice.value, 'system');
  first.storage(themeKey, null);
  assert.equal(firstChoice.value, 'system');
  const blocked = browser(new Map(), { storageBlocked: true, dark: true });
  blocked.run(script);
  blocked.ready();
  assert.equal(blocked.document.documentElement.dataset.theme, 'system');
  assert.doesNotThrow(() => blocked.setDark(false));
});

test('automatic copy succeeds once for a device code across polling, reloads and tabs; Open GitHub does not overwrite', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const storage = new Map();
  for (const [index, tab] of [browser(storage), browser(storage)].entries()) {
    const controls = deviceControls(tab);
    tab.run(script); tab.ready();
    await flush();
    assert.deepEqual(tab.attempts, index === 0 ? [code] : []);
    controls.open.event('click');
    assert.match(controls.status.textContent, /copied/i);
  }
  const tab = browser(storage);
  const controls = deviceControls(tab);
  tab.run(script); tab.ready(); await flush();
  assert.deepEqual(tab.attempts, []);
  assert.match(controls.status.textContent, /copied/i);
  assert.match(storage.get(copyKey), /^copied:[a-f0-9]{64}$/);
  controls.copy.event('click');
  await flush();
  assert.deepEqual(tab.attempts, [code], 'manual copying may deliberately retry');
  const next = browser(storage);
  const nextControls = deviceControls(next, 'b'.repeat(64));
  next.run(script); next.ready(); await flush();
  assert.deepEqual(next.attempts, [code]);
  assert.match(nextControls.status.textContent, /copied/i);
  assert.equal(storage.get(copyKey), `copied:${'b'.repeat(64)}`);
});

test('denied clipboard is not retried by polling, retries on Open GitHub, and manual selection remains available', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const storage = new Map();
  const first = browser(storage, { clipboard: 'denied' });
  const controls = deviceControls(first);
  first.run(script); first.ready(); await flush();
  assert.deepEqual(first.attempts, [code]);
  assert.match(controls.status.textContent, /manually|select/i);
  const reloaded = browser(storage, { clipboard: 'denied' });
  const reloadedControls = deviceControls(reloaded);
  reloaded.run(script); reloaded.ready(); await flush();
  assert.deepEqual(reloaded.attempts, []);
  reloaded.setClipboard('available');
  reloadedControls.open.event('click');
  await flush();
  assert.deepEqual(reloaded.attempts, [code]);
  assert.match(reloadedControls.status.textContent, /copied/i);
  reloadedControls.open.event('click');
  assert.deepEqual(reloaded.attempts, [code]);

  const manual = browser(new Map(), { clipboard: 'denied' });
  const manualControls = deviceControls(manual);
  manual.run(script); manual.ready(); await flush();
  manualControls.copy.event('click');
  await flush();
  assert.deepEqual(manual.attempts, [code, code]);
  assert.equal(manual.selections.length, 1);
  assert.equal(manual.selections[0].node, manualControls.codeElement);
  assert.match(manualControls.status.textContent, /manually|select/i);
  const unavailable = browser(new Map(), { noClipboard: true });
  const unavailableControls = deviceControls(unavailable);
  unavailable.run(script); unavailable.ready(); await flush();
  unavailableControls.copy.event('click');
  assert.equal(unavailable.selections.length, 1);
  assert.match(unavailableControls.status.textContent, /manually|select/i);
});

test('copy cannot race with Open GitHub, and blocked storage never prevents copy or theme handling', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const tab = browser(new Map(), { clipboard: 'pending', storageBlocked: true });
  const controls = deviceControls(tab);
  tab.run(script); tab.ready();
  assert.deepEqual(tab.attempts, [code]);
  controls.open.event('click');
  tab.settle(); await flush();
  assert.deepEqual(tab.attempts, [code]);
  assert.deepEqual(tab.clipboardContents, [code]);
  assert.match(controls.status.textContent, /copied/i);
  const explicit = tab.choice();
  tab.elements.set('choices', [explicit]);
  tab.ready();
  explicit.value = 'dark';
  assert.doesNotThrow(() => explicit.event('change'));
  assert.equal(tab.document.documentElement.dataset.theme, 'dark');
});

test('copy markers survive polling reloads when localStorage throws but sessionStorage works', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const sessionStorage = new Map();
  const tabName = { value: 'existing tab name' };
  const options = { storageBlocked: true, sessionStorage, tabName };
  const load = (flow, overrides = {}) => {
    const tab = browser(new Map(), { ...options, ...overrides });
    const controls = deviceControls(tab, flow);
    tab.run(script); tab.ready();
    return { tab, controls };
  };
  const flow = 'a'.repeat(64);
  const first = load(flow);
  await flush();
  assert.deepEqual(first.tab.attempts, [code]);
  const choice = first.tab.choice();
  first.tab.elements.set('choices', [choice]);
  first.tab.ready();
  choice.value = 'dark';
  choice.event('change');
  assert.equal(sessionStorage.has(themeKey), false, 'theme must not use the copy fallback');
  for (let poll = 0; poll < 3; poll++) {
    const reloaded = load(flow);
    await flush();
    assert.deepEqual(reloaded.tab.attempts, [], 'polling must not overwrite an earlier copy');
    reloaded.controls.open.event('click');
    assert.deepEqual(reloaded.tab.attempts, []);
    assert.match(reloaded.controls.status.textContent, /copied/i);
    assert.equal(reloaded.tab.document.documentElement.dataset.theme, 'system');
  }
  assert.equal(sessionStorage.get(copyKey), `copied:${flow}`);
  assert.equal(sessionStorage.has(themeKey), false);
  const manual = load(flow);
  manual.controls.copy.event('click');
  await flush();
  assert.deepEqual(manual.tab.attempts, [code], 'explicit manual copying remains available');
  assert.ok(tabName.value.startsWith('existing tab name'));
  assert.ok(!tabName.value.includes(code), 'window.name never stores the device code');
  const next = load('b'.repeat(64));
  await flush();
  assert.deepEqual(next.tab.attempts, [code], 'a new flow still copies automatically');
});

test('copy markers use a dedicated window.name suffix when both storages throw, preserving existing names and explicit retry', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const sessionStorage = new Map();
  const tabName = { value: 'owner-name|other=value' };
  const options = { storageBlocked: true, sessionBlocked: true, sessionStorage, tabName };
  const load = (flow, overrides = {}) => {
    const tab = browser(new Map(), { ...options, ...overrides });
    const controls = deviceControls(tab, flow);
    tab.run(script); tab.ready();
    return { tab, controls };
  };
  const flow = 'a'.repeat(64);
  const first = load(flow, { clipboard: 'denied' });
  await flush();
  assert.deepEqual(first.tab.attempts, [code]);
  for (let poll = 0; poll < 2; poll++) {
    const reloaded = load(flow);
    await flush();
    assert.deepEqual(reloaded.tab.attempts, [], 'a failed automatic attempt is not repeated by polling');
    assert.match(reloaded.controls.status.textContent, /manually|select/i);
  }
  assert.equal(tabName.value, `owner-name|other=value|archon-lite-device-copy:attempted:${flow}`);
  assert.ok(!tabName.value.includes(code));
  const retry = load(flow);
  retry.controls.open.event('click');
  await flush();
  assert.deepEqual(retry.tab.attempts, [code]);
  assert.equal(tabName.value, `owner-name|other=value|archon-lite-device-copy:copied:${flow}`);
  for (let poll = 0; poll < 2; poll++) {
    const reloaded = load(flow);
    await flush();
    assert.deepEqual(reloaded.tab.attempts, []);
    reloaded.controls.open.event('click');
    assert.deepEqual(reloaded.tab.attempts, []);
    assert.match(reloaded.controls.status.textContent, /copied/i);
  }
  const next = 'b'.repeat(64);
  const manual = load(next, { clipboard: 'denied' });
  await flush();
  manual.controls.copy.event('click');
  await flush();
  assert.deepEqual(manual.tab.attempts, [code, code]);
  assert.equal(manual.tab.selections.length, 1);
  assert.equal(manual.tab.selections[0].node, manual.controls.codeElement);
  assert.equal(tabName.value, `owner-name|other=value|archon-lite-device-copy:attempted:${next}`);
  assert.equal(sessionStorage.size, 0);
});
