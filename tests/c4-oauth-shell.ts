import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright';
import { origin } from './c4-hosted-support.ts';

export type Theme = 'light' | 'dark';
type Preference = Theme | 'system';
type Frame = { time: number; palette: string; ink: string; canvas: string; body: string };
type PaintTrace = { frames: Frame[]; paint: Record<string, number> };
declare global {
  interface Window { oauthPaintTrace?: PaintTrace }
}

const key = 'archon-lite.theme';
const canvas = { light: 'rgb(245, 246, 248)', dark: 'rgb(16, 20, 28)' };
const ink = { light: 'rgb(25, 35, 51)', dark: 'rgb(237, 241, 248)' };
const picker = (page: Page) => page.getByRole('combobox', { name: 'Theme', exact: true });

export async function armShellPaint(page: Page) {
  await page.addInitScript(() => {
    const trace: PaintTrace = window.oauthPaintTrace = { frames: [], paint: {} };
    const observer = new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) trace.paint[entry.name] = entry.startTime;
    });
    observer.observe({ type: 'paint', buffered: true });
    const sample = () => {
      const time = performance.now();
      if (document.body) {
        const style = getComputedStyle(document.documentElement);
        trace.frames.push({ time, palette: style.colorScheme, ink: style.color,
          canvas: style.backgroundColor, body: getComputedStyle(document.body).backgroundColor });
      }
      if (trace.frames.length >= 180 || time > 4_000 ||
          (trace.paint['first-contentful-paint'] !== undefined && time > trace.paint['first-contentful-paint'])) {
        observer.disconnect();
      } else {
        requestAnimationFrame(sample);
      }
    };
    requestAnimationFrame(sample);
  });
}

async function observePaint(page: Page): Promise<PaintTrace> {
  const trace = await page.waitForFunction(() => {
    const trace = window.oauthPaintTrace;
    if (trace && trace.paint['first-paint'] > 0 && trace.paint['first-contentful-paint'] > 0 &&
        trace.frames.some(frame => frame.time > trace.paint['first-contentful-paint'])) return trace;
  }, undefined, { timeout: 4_000 });
  const result = await trace.jsonValue();
  assert.ok(result, 'Missing paint trace');
  return result;
}

function assertFirstPaint(trace: PaintTrace, theme: Theme) {
  const fp = trace.paint['first-paint'];
  const fcp = trace.paint['first-contentful-paint'];
  const first = trace.frames.findLastIndex(frame => frame.time <= fp);
  const last = trace.frames.findIndex(frame => frame.time > fcp);
  assert.ok(fcp >= fp && first !== -1 && last > first, 'Missing frame evidence around first paint and FCP');
  for (const frame of trace.frames.slice(first, last + 1)) {
    assert.ok(frame.palette === theme && frame.ink === ink[theme] &&
      frame.canvas === canvas[theme] && frame.body === canvas[theme], 'Wrong rendered palette at first paint or FCP');
  }
}

export async function checkPaint(page: Page, navigate: () => Promise<unknown>, theme: Theme) {
  const url = `${origin}/oauth.js`;
  let requested = false;
  const release = Promise.withResolvers<void>();
  const continued = Promise.withResolvers<boolean>();
  const hold = async (route: Route) => {
    requested = true;
    await release.promise;
    continued.resolve(await route.continue().then(() => true, () => false));
  };
  await page.route(url, hold, { times: 1 });
  try {
    await navigate(); // commit only: the real deferred admission script is still held
    const trace = await observePaint(page);
    assert.ok(requested, 'Deferred admission was not held during paint');
    assert.equal(await page.evaluate(() => document.readyState), 'interactive');
    assertFirstPaint(trace, theme);
  } finally {
    release.resolve();
    if (requested) await continued.promise;
    await page.unroute(url, hold);
  }
  assert.ok(await continued.promise, 'Deferred admission request did not resume');
  await page.waitForLoadState('domcontentloaded', { timeout: 8_000 });
}

const visit = (page: Page, path: string) => page.goto(`${origin}${path}`, { waitUntil: 'commit', timeout: 8_000 });

// Negative control for the same frame predicate. Navigate the actual login document
// in an extra disposable tab, then give it the correct computed palette too late.
export async function rejectLateTheme(owner: Page) {
  const page = await owner.context().newPage();
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await armShellPaint(page);
    await visit(page, '/login');
    const trace = await observePaint(page);
    await page.evaluate(({ canvas, ink }) => {
      for (const element of [document.documentElement, document.body]) {
        element.style.backgroundColor = canvas;
        element.style.color = ink;
        element.style.colorScheme = 'dark';
      }
    }, { canvas: canvas.dark, ink: ink.dark });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), canvas.dark);
    assert.throws(() => assertFirstPaint(trace, 'dark'), /Wrong rendered palette at first paint or FCP/);
    console.log('OAuth shell prepaint probe rejected a deliberately late palette change.');
  } finally { await page.close(); }
}

async function expectPalette(page: Page, preference: Preference, theme: Theme) {
  await picker(page).waitFor({ timeout: 4_000 });
  await page.waitForFunction(({ preference, theme, canvas, ink }) => {
    const select = document.querySelector<HTMLSelectElement>('#theme');
    const root = getComputedStyle(document.documentElement);
    return select?.value === preference && root.colorScheme === theme && root.color === ink &&
      root.backgroundColor === canvas && getComputedStyle(document.body).backgroundColor === canvas;
  }, { preference, theme, canvas: canvas[theme], ink: ink[theme] }, { timeout: 4_000 });
}

export async function signedOutThemes(first: Page, other: Page) {
  await Promise.all([armShellPaint(first), armShellPaint(other)]);
  await Promise.all([first.emulateMedia({ colorScheme: 'light' }), other.emulateMedia({ colorScheme: 'dark' })]);
  await checkPaint(first, () => visit(first, '/login'), 'light');
  await checkPaint(other, () => visit(other, '/login'), 'dark');
  const sibling = await first.context().newPage();
  try {
    await sibling.emulateMedia({ colorScheme: 'light' });
    await visit(sibling, '/login');
    const both = (preference: Preference, theme: Theme) =>
      Promise.all([expectPalette(first, preference, theme), expectPalette(sibling, preference, theme)]);
    const liveMedia = async (theme: Theme) => {
      await Promise.all([first, sibling].map(page => page.emulateMedia({ colorScheme: theme })));
    };
    const unchanged = await Promise.all([first, sibling].map(page => page.evaluate(() => performance.timeOrigin)));
    await both('system', 'light');
    await liveMedia('dark');
    await both('system', 'dark');
    await liveMedia('light');
    await both('system', 'light');
    await picker(first).selectOption('dark');
    await both('dark', 'dark');
    await picker(sibling).selectOption('system');
    await both('system', 'light');
    await liveMedia('dark');
    await both('system', 'dark');
    await liveMedia('light');
    await both('system', 'light');
    const writer = await first.context().newPage();
    try {
      await visit(writer, '/login');
      await writer.evaluate(key => localStorage.setItem(key, 'light'), key);
      await both('light', 'light');
      await liveMedia('dark');
      await both('light', 'light');
      await writer.evaluate(key => localStorage.removeItem(key), key);
      await both('system', 'dark');
      await writer.evaluate(key => localStorage.setItem(key, 'not-a-theme'), key);
      await both('system', 'dark');
      await writer.evaluate(key => localStorage.setItem(key, 'light'), key);
      await both('light', 'light');
      await writer.evaluate(() => localStorage.clear());
      await both('system', 'dark');
    } finally { await writer.close(); }
    assert.deepEqual(await Promise.all([first, sibling].map(page => page.evaluate(() => performance.timeOrigin))), unchanged);
    await expectPalette(other, 'system', 'dark');
  } finally { await sibling.close(); }

  for (const method of ['getItem', 'setItem'] as const) {
    const blocked = await first.context().newPage();
    try {
      await blocked.addInitScript(method => {
        Object.defineProperty(Storage.prototype, method, { value: () => { throw new DOMException('Unavailable'); } });
      }, method);
      await blocked.emulateMedia({ colorScheme: 'dark' });
      await visit(blocked, '/login');
      await blocked.getByRole('button', { name: 'Continue in this browser' }).waitFor({ timeout: 4_000 });
      await expectPalette(blocked, 'system', 'dark');
      if (method === 'setItem') {
        await picker(blocked).selectOption('light');
        await expectPalette(blocked, 'system', 'dark');
      }
    } finally { await blocked.close(); }
  }

  await first.emulateMedia({ colorScheme: 'light' });
  await picker(first).selectOption('dark');
  await picker(other).selectOption('light');
  await checkPaint(first, () => visit(first, '/login'), 'dark');
  await checkPaint(other, () => visit(other, '/login'), 'light');
}

export async function oauthShellAssets(page: Page) {
  const document = await page.goto(`${origin}/login`, { waitUntil: 'domcontentloaded', timeout: 8_000 });
  assert.equal(document?.status(), 200);
  assert.equal(document?.headers()['content-security-policy'],
    "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'self'");
  assert.equal(document?.headers()['cache-control'], 'no-store');
  const assets = await page.evaluate(async () => {
    const scripts = performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname);
    const fetches = await Promise.all(['/oauth.css', '/oauth-theme.js'].map(async path => {
      const response = await fetch(path, { redirect: 'error' });
      return { status: response.status, type: response.headers.get('content-type'), cache: response.headers.get('cache-control'),
        stylesAllowed: response.headers.get('content-security-policy')?.includes('style-src') ?? null };
    }));
    return { scripts, fetches };
  });
  assert.ok(['/oauth.css', '/oauth-theme.js', '/oauth.js'].every(path => assets.scripts.includes(path)));
  assert.deepEqual(assets.fetches, [
    { status: 200, type: 'text/css; charset=utf-8', cache: 'no-store', stylesAllowed: false },
    { status: 200, type: 'text/javascript; charset=utf-8', cache: 'no-store', stylesAllowed: false },
  ]);
}

export async function assertOnlyThemeStored(page: Page) {
  assert.ok(await page.evaluate(key => Object.keys(localStorage).every(field => field === key) &&
    [null, 'light', 'dark', 'system'].includes(localStorage.getItem(key)) && sessionStorage.length === 0, key));
}

async function contrast(page: Page) {
  const result = await page.evaluate(() => {
    const rgba = (value: string) => value.match(/[\d.]+/g)?.map(Number) ?? [];
    const luminance = (channels: number[]) => channels.slice(0, 3).map(channel => {
      const c = channel / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    }).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
    let minimum = Infinity;
    const failures: string[] = [];
    for (const element of document.querySelectorAll('body *')) {
      if ((!Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) &&
          !element.matches('input, textarea, select')) || element.matches('option, script') ||
          !element.getClientRects().length) continue;
      const style = getComputedStyle(element);
      if (style.visibility !== 'visible') continue;
      let background: number[] = [];
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const channels = rgba(getComputedStyle(ancestor).backgroundColor);
        if (channels.length === 3 || channels[3] === 1) { background = channels; break; }
        if (channels[3] !== 0) break;
      }
      const foreground = rgba(style.color);
      if (background.length < 3 || foreground.length < 3 || (foreground.length === 4 && foreground[3] !== 1)) {
        failures.push(`${element.localName}: unresolved colors`);
        continue;
      }
      const light = luminance(foreground), dark = luminance(background);
      const ratio = (Math.max(light, dark) + .05) / (Math.min(light, dark) + .05);
      const size = parseFloat(style.fontSize);
      const minimumRatio = size >= 24 || (size >= 18.67 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
      minimum = Math.min(minimum, ratio);
      if (ratio < minimumRatio) failures.push(`${element.localName}#${element.id}: ${ratio.toFixed(2)}`);
    }
    return { minimum, failures };
  });
  assert.deepEqual(result.failures, []);
  assert.ok(Number.isFinite(result.minimum));
  return result.minimum;
}

async function focused(page: Page, id: string) {
  assert.ok(await page.evaluate(id => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || !element.matches(id) || element.closest('[hidden]')) return false;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return element.matches(':focus-visible') && parseFloat(style.outlineWidth) >= 2 && style.outlineStyle !== 'none' &&
      box.left >= 4 && box.right <= innerWidth - 4 && box.top >= 4 && box.bottom <= innerHeight - 4;
  }, id), `Missing visible keyboard focus on ${id}`);
}

export async function shellLayout(page: Page, view: 'sign-in' | 'list' | 'detail') {
  const viewport = page.viewportSize();
  assert.ok(viewport);
  const theme = picker(page);
  const saved = await theme.inputValue();
  const url = page.url();
  const requests: string[] = [];
  const record = (request: { url(): string }) => requests.push(new URL(request.url()).pathname);
  page.on('request', record);
  const rail = page.locator('#session-rail');
  const toggle = page.getByRole('button', { name: 'Workspace menu', exact: true });
  const storage = () => page.evaluate(() => ({
    local: Object.keys(localStorage).sort(),
    session: Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)]),
  }));
  const before = await storage();
  const opened = async (value: boolean) => {
    await page.locator(`#rail-toggle[aria-expanded="${value}"]`).waitFor({ timeout: 2_000 });
    assert.equal(await rail.isVisible(), value);
  };
  let minimum = Infinity;
  try {
    assert.equal(await toggle.getAttribute('aria-controls'), 'session-rail');
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      for (const palette of ['light', 'dark'] as const) {
        await theme.selectOption(palette);
        await expectPalette(page, palette, palette);
        const defaultOpen = width === 1280;
        await opened(defaultOpen);
        await toggle.focus();
        await page.keyboard.press('Tab');
        await focused(page, '#theme');
        await page.keyboard.press('Shift+Tab');
        await focused(page, '#rail-toggle');
        await page.keyboard.press('Enter');
        await opened(!defaultOpen);
        await focused(page, '#rail-toggle');
        if (defaultOpen) {
          await page.keyboard.press('Tab');
          await focused(page, '#theme');
          await page.keyboard.press('Tab');
          if (view === 'sign-in') await focused(page, '#start');
          else assert.ok(await page.evaluate(() => !document.activeElement?.closest('#session-rail')));
          await toggle.focus();
          await page.keyboard.press('Enter');
        }
        await opened(true);
        if (view === 'sign-in') {
          await theme.focus();
          await page.keyboard.press('Tab');
          await focused(page, '#start');
          await page.keyboard.press('Tab');
          await focused(page, '#recover');
        } else {
          await theme.focus();
          await page.keyboard.press('Tab');
          await focused(page, '#back');
          await page.keyboard.press('Escape');
          await opened(false);
          await focused(page, '#rail-toggle');
          await page.keyboard.press('Enter');
          await opened(true);
        }
        await toggle.hover();
        minimum = Math.min(minimum, await contrast(page));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'OAuth viewport overflow');
        if (!defaultOpen) await toggle.click();
      }
    }
  } finally {
    page.off('request', record);
    await page.setViewportSize(viewport);
    if (viewport.width > 700) await opened(true);
    await theme.selectOption(saved);
  }
  assert.equal(page.url(), url);
  assert.deepEqual(await storage(), before);
  await assertOnlyThemeStored(page);
  assert.deepEqual(requests, [], 'Presentation interactions caused requests');
  console.log(`OAuth ${view} keyboard and viewport audit (1280/360 px, both themes); minimum text contrast ${minimum.toFixed(2)}:1.`);
}

export async function admittedShell(page: Page, detail: string, theme: Theme) {
  const back = page.getByRole('link', { name: 'All Sessions', exact: true });
  const navigate = (path: string, press: () => Promise<void>) =>
    checkPaint(page, async () => {
      await Promise.all([page.waitForURL(`${origin}${path}`, { waitUntil: 'commit', timeout: 8_000 }), press()]);
    }, theme);
  await checkPaint(page, () => page.reload({ waitUntil: 'commit', timeout: 8_000 }), theme);
  await back.waitFor({ timeout: 8_000 });
  const draft = page.locator('#pending-content:not(:disabled)');
  await draft.waitFor({ timeout: 4_000 });
  const text = 'synthetic-unsent-draft-'.repeat(16);
  await draft.fill(text);
  await shellLayout(page, 'detail');
  assert.equal(await draft.inputValue(), text);
  await draft.fill('');
  assert.equal(await back.getAttribute('href'), '/');
  await navigate('/', () => back.press('Enter'));
  const session = page.locator(`#sessions a[href="${detail}"]`);
  await session.waitFor({ timeout: 8_000 });
  await shellLayout(page, 'list');
  await navigate(detail, () => session.press('Enter'));
  await back.waitFor({ timeout: 8_000 });
  await expectPalette(page, theme, theme);
}
