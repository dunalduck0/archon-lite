import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { GitHubClient } from '../../dist/identity/github.js';
import { Identity } from '../../dist/identity/identity.js';
import { IdentityStore } from '../../dist/identity/store.js';
import { createWebHandler } from '../../dist/web/server.js';
import { listen, startFakeGitHub, temporaryDatabase } from '../identity/helpers.mjs';

const code = 'ABCD-0001';
const copyKey = 'archon-lite-device-copy';
const themeKey = 'archon-lite-theme';

async function pages(t) {
  const config = await temporaryDatabase(t);
  const store = IdentityStore.fromConfig(config);
  t.after(() => store.close());
  const fake = await startFakeGitHub(t);
  fake.state.interval = 5;
  const identity = new Identity({ store, github: new GitHubClient('test-client', fake.endpoints) });
  const base = await listen(t, createWebHandler(() => identity));
  const start = await fetch(`${base}/auth/github`, { redirect: 'manual' });
  assert.equal(start.status, 303);
  assert.equal(start.headers.get('location'), '/auth/github/device');
  const cookie = start.headers.getSetCookie()[0]?.split(';')[0];
  assert.match(cookie, /^__Host-archon_signin=/);
  return { base, get: async path => fetch(`${base}${path}`, path === '/auth/github/device' ? { headers: { cookie } } : {}) };
}

function browser(storage = new Map(), options = {}) {
  const listeners = new Map();
  const mediaListeners = new Set();
  const elements = new Map();
  let osDark = options.dark ?? false;
  let clipboard = options.clipboard ?? 'available';
  let inFlight;
  let focused = options.focused ?? true;
  let activation = options.activation ?? true;
  let activeWrites = 0;
  let maxActiveWrites = 0;
  const attempts = [];
  const attemptContexts = [];
  const selections = [];
  const clipboardContents = [];
  let selectionRange = null;
  const selection = {
    get rangeCount() { return selectionRange ? 1 : 0; },
    get isCollapsed() { return !selectionRange; },
    get anchorNode() { return selectionRange?.node ?? null; },
    get focusNode() { return selectionRange?.node ?? null; },
    get anchorOffset() { return 0; },
    get focusOffset() { return selectionRange ? 1 : 0; },
    removeAllRanges() { selectionRange = null; },
    addRange(range) { selectionRange = range; selections.push(range); },
    getRangeAt() { return selectionRange; }
  };
  const timers = new Map();
  let nextTimer = 0;
  let now = 0;
  let reloads = 0;
  const document = {
    readyState: 'loading',
    documentElement: { dataset: {}, setAttribute(name, value) { this.dataset[name.slice(5)] = value; } },
    addEventListener(name, handler) { listeners.set(name, handler); },
    querySelectorAll(selector) { return selector === '[data-theme-choice]' ? (elements.get('choices') ?? []) : []; },
    querySelector(selector) { return elements.get(selector) ?? null; },
    hasFocus() { return focused; },
    getSelection() { return selection; },
    createRange() { return { selectNodeContents(node) { this.node = node; }, intersectsNode(node) { return this.node === node; } }; }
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
  const navigator = { ...(options.locks ? { locks: options.locks } : {}), ...(options.noClipboard ? {} : { userActivation: { get isActive() { return activation; } }, clipboard: {
    writeText(value) {
      attempts.push(value);
      attemptContexts.push({ focused, activation });
      activeWrites += 1;
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
      const finish = () => { activeWrites -= 1; };
      if (clipboard === 'pending') return new Promise((resolve, reject) => {
        inFlight = (success = true) => {
          finish();
          if (success) { clipboardContents.push(value); resolve(); } else reject(Error('denied'));
        };
      });
      if (clipboard === 'denied') { finish(); return Promise.reject(Error('denied')); }
      finish();
      clipboardContents.push(value);
      return Promise.resolve();
    }
  } }) };
  const window = {
    localStorage, sessionStorage, matchMedia, navigator, document,
    location: { reload() { reloads += 1; } },
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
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
    const item = { textContent: '', dataset: {}, focus() {}, addEventListener(name, handler) { handlers.set(name, handler); }, event(name, options = {}) {
      const event = { button: 0, defaultPrevented: false, ...options, preventDefault() { this.defaultPrevented = true; } };
      handlers.get(name)?.(event);
      return event;
    } };
    elements.set(selector, item);
    return item;
  }
  return {
    document, window, attempts, attemptContexts, selections, clipboardContents, elements,
    get maxActiveWrites() { return maxActiveWrites; },
    get reloads() { return reloads; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].callback();
      }
      now = end;
    },
    select(node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.addRange(range);
      listeners.get('selectionchange')?.();
    },
    clearSelection() { selection.removeAllRanges(); listeners.get('selectionchange')?.(); },
    dispatch(name, event = {}) { listeners.get(name)?.(event); },
    run(script) { vm.runInContext(script, context); },
    ready() { document.readyState = 'complete'; listeners.get('DOMContentLoaded')?.(); },
    storage(key, value, update = true) {
      if (update) {
        if (key === null) storage.clear();
        else if (value === null) storage.delete(key);
        else storage.set(key, value);
      }
      listeners.get('storage')?.({ key, newValue: value });
    },
    setDark(value) { osDark = value; for (const handler of mediaListeners) handler(); },
    setClipboard(value) { clipboard = value; },
    setFocused(value) { focused = value; },
    setActivation(value) { activation = value; },
    settle(success = true) { inFlight(success); },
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
  codeElement.dataset.refreshSeconds = '5';
  return { copy, open, status, codeElement };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

async function scriptAt(get) {
  const response = await get('/assets/site.js');
  assert.equal(response.status, 200, 'the same-origin browser script must exist');
  return response.text();
}

function sharedLocks() {
  const queues = new Map();
  const requests = [];
  return {
    requests,
    request(name, callback) {
      requests.push(name);
      const prior = queues.get(name) ?? Promise.resolve();
      let release;
      const next = new Promise(resolve => { release = resolve; });
      queues.set(name, next);
      return prior.then(callback).finally(release);
    }
  };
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
  assert.match(page, /<noscript><meta http-equiv="refresh" content="5"><\/noscript>/);
  assert.equal((page.match(/<meta http-equiv="refresh"/g) ?? []).length, 1);
  assert.match(page, /<code class="user-code" data-device-code data-flow="[a-f0-9]{64}" data-refresh-seconds="5" tabindex="0">ABCD-0001<\/code>/);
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

test('stale theme storage events read the latest shared value and clear events use actual storage', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const storage = new Map([[themeKey, 'dark']]);
  const tab = browser(storage);
  const choice = tab.choice();
  tab.elements.set('choices', [choice]);
  tab.run(script); tab.ready();
  assert.equal(choice.value, 'dark');
  tab.storage(themeKey, 'light', false);
  assert.equal(choice.value, 'dark');
  assert.equal(tab.document.documentElement.dataset.theme, 'dark');
  tab.storage(null, null, false);
  assert.equal(choice.value, 'dark');
  tab.storage('unrelated', 'light', false);
  assert.equal(choice.value, 'dark');
  tab.storage(null, null);
  assert.equal(choice.value, 'system');
  assert.equal(tab.document.documentElement.dataset.theme, 'system');
  tab.storage(themeKey, 'dark', false);
  assert.equal(choice.value, 'system', 'an absent current value wins over a stale event');
  const blocked = browser(new Map(), { storageBlocked: true });
  blocked.run(script); blocked.ready();
  blocked.storage(themeKey, 'dark');
  assert.equal(blocked.document.documentElement.dataset.theme, 'dark', 'event fallback when storage is inaccessible');
  blocked.storage(null, null);
  assert.equal(blocked.document.documentElement.dataset.theme, 'system');
});

test('Open GitHub preserves navigation and does not retry a pending rejection in the background', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const tab = browser(new Map(), { clipboard: 'pending' });
  const controls = deviceControls(tab);
  tab.run(script); tab.ready();
  assert.deepEqual(tab.attempts, [code]);
  assert.equal(controls.open.event('click').defaultPrevented, false, 'the real link must open synchronously');
  tab.setFocused(false);
  tab.setActivation(false);
  tab.setClipboard('available');
  tab.settle(false);
  await flush();
  assert.deepEqual(tab.attempts, [code], 'do not retry after navigation takes focus');
  assert.match(controls.status.textContent, /return|again|retry/i);
  tab.setFocused(true);
  tab.setActivation(true);
  assert.equal(controls.open.event('click').defaultPrevented, false);
  assert.deepEqual(tab.attempts, [code, code], 'the next explicit click retries from a gesture');
  assert.deepEqual(tab.attemptContexts[1], { focused: true, activation: true });
  await flush();
  assert.equal(tab.maxActiveWrites, 1);
  assert.match(controls.status.textContent, /copied/i);
});

test('modified primary Open GitHub clicks retry denied automatic copying without changing navigation', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
    const tab = browser(new Map(), { clipboard: 'denied' });
    const controls = deviceControls(tab);
    tab.run(script); tab.ready();
    await flush();
    assert.deepEqual(tab.attempts, [code]);
    tab.setClipboard('available');
    const click = controls.open.event('click', { [modifier]: true });
    assert.equal(click.defaultPrevented, false, 'the anchor must retain native modified navigation');
    assert.equal(click[modifier], true);
    assert.deepEqual(tab.attempts, [code, code], `${modifier} primary click must retry immediately`);
    assert.deepEqual(tab.attemptContexts[1], { focused: true, activation: true });
    await flush();
    assert.match(controls.status.textContent, /copied/i);
  }
  for (const button of [1, 2]) {
    const tab = browser(new Map(), { clipboard: 'denied' });
    const controls = deviceControls(tab);
    tab.run(script); tab.ready();
    await flush();
    tab.setClipboard('available');
    assert.equal(controls.open.event('click', { button }).defaultPrevented, false);
    assert.deepEqual(tab.attempts, [code], 'non-primary buttons do not copy');
  }
});

test('Copy code explicitly retries a pending rejection only while focused and gesture-active, without overlap', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const tab = browser(new Map(), { clipboard: 'pending' });
  const controls = deviceControls(tab);
  tab.run(script); tab.ready();
  controls.copy.event('click');
  assert.deepEqual(tab.attempts, [code], 'no overlapping clipboard call');
  tab.setClipboard('available');
  tab.settle(false);
  await flush();
  assert.deepEqual(tab.attempts, [code, code], 'explicit Copy code retries after the prior write settles');
  assert.deepEqual(tab.attemptContexts[1], { focused: true, activation: true });
  assert.equal(tab.maxActiveWrites, 1);
  assert.equal(tab.selections.length, 0);
  assert.match(controls.status.textContent, /copied/i);

  const expired = browser(new Map(), { clipboard: 'pending' });
  const expiredControls = deviceControls(expired);
  expired.run(script); expired.ready();
  expiredControls.copy.event('click');
  expired.setClipboard('available');
  expired.setActivation(false);
  expired.settle(false);
  await flush();
  assert.deepEqual(expired.attempts, [code], 'do not rely on an expired gesture');
  assert.match(expiredControls.status.textContent, /again|retry/i);
  assert.equal(expired.selections.length, 1);
  expired.setActivation(true);
  expiredControls.copy.event('click');
  assert.deepEqual(expired.attempts, [code, code]);
  await flush();
  assert.match(expiredControls.status.textContent, /copied/i);

  const success = browser(new Map(), { clipboard: 'pending' });
  const successControls = deviceControls(success);
  success.run(script); success.ready();
  successControls.copy.event('click');
  successControls.copy.event('click');
  success.settle();
  await flush();
  assert.deepEqual(success.attempts, [code], 'multiple explicit clicks do not duplicate a successful pending write');
  assert.equal(success.maxActiveWrites, 1);
});

test('device polling uses a JS timer and defers while manual copying or selection is active', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const tab = browser(new Map(), { clipboard: 'denied' });
  const controls = deviceControls(tab);
  tab.run(script); tab.ready();
  await flush();
  tab.advance(4999);
  assert.equal(tab.reloads, 0);
  tab.advance(1);
  assert.equal(tab.reloads, 1, 'a failed automatic copy alone must not stop sign-in polling');

  tab.select(controls.codeElement);
  tab.advance(5000);
  assert.equal(tab.reloads, 1, 'selection of the device code defers polling');
  tab.dispatch('copy');
  tab.advance(5000);
  assert.equal(tab.reloads, 2, 'copy clears manual state even when selection remains');

  tab.clearSelection();
  tab.select(controls.codeElement);
  tab.advance(5000);
  assert.equal(tab.reloads, 2);
  tab.clearSelection();
  tab.advance(5000);
  assert.equal(tab.reloads, 3, 'selection clear resumes polling');

  controls.copy.event('click');
  await flush();
  assert.equal(tab.selections.at(-1).node, controls.codeElement);
  tab.advance(5000);
  assert.equal(tab.reloads, 3, 'manual Copy selection also defers polling');
  tab.dispatch('focusout', { target: controls.codeElement });
  tab.advance(5000);
  assert.equal(tab.reloads, 4, 'focusout clears manual selection');

  tab.select(controls.codeElement);
  tab.advance(5000);
  assert.equal(tab.reloads, 4);
  tab.dispatch('blur');
  tab.advance(5000);
  assert.equal(tab.reloads, 5, 'window blur also resumes polling');
});

test('Web Locks serialize automatic clipboard claims across concurrent tabs for the same flow', async t => {
  const { get } = await pages(t);
  const script = await scriptAt(get);
  const storage = new Map();
  const locks = sharedLocks();
  const first = browser(storage, { clipboard: 'pending', locks });
  const second = browser(storage, { clipboard: 'pending', locks });
  const firstControls = deviceControls(first);
  const secondControls = deviceControls(second);
  first.run(script); first.ready();
  second.run(script); second.ready();
  await flush();
  assert.deepEqual(locks.requests, [`${copyKey}:${'a'.repeat(64)}`, `${copyKey}:${'a'.repeat(64)}`]);
  assert.deepEqual(first.attempts, [code]);
  assert.deepEqual(second.attempts, [], 'the second tab must wait for the first auto claim');
  first.settle();
  await flush();
  assert.deepEqual(second.attempts, [], 'a queued tab sees the first successful claim');
  assert.match(secondControls.status.textContent, /copied/i);
  assert.match(firstControls.status.textContent, /copied/i);
  assert.equal(storage.get(copyKey), `copied:${'a'.repeat(64)}`);

  const failedStorage = new Map();
  const failedLocks = sharedLocks();
  const failed = browser(failedStorage, { clipboard: 'pending', locks: failedLocks });
  const queued = browser(failedStorage, { clipboard: 'available', locks: failedLocks });
  deviceControls(failed); deviceControls(queued);
  failed.run(script); failed.ready();
  queued.run(script); queued.ready();
  await flush();
  failed.settle(false);
  await flush();
  assert.deepEqual(failed.attempts, [code]);
  assert.deepEqual(queued.attempts, [], 'a queued tab also respects an attempted claim after failure');
});
