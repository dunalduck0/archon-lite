import assert from 'node:assert/strict';
import type { Page, Request } from 'playwright';
import { importedId, nativeId } from './c4-upgrade-v04.ts';

export const deliveryHeading = 'Synthetic PR status — fixture only';
export const deliveryPath = (id: string) => `/api/sessions/${id}/delivery-status`;
export const statusRequest = (request: Request) => new URL(request.url()).pathname.endsWith('/delivery-status');
const rows = ['demo-pr-12 — open · build: passed · test: pending', 'demo-pr-34 — merged · test: passed'];

export async function verifyDelivery(a: Page, b: Page, origin: string, beforeRestart: boolean) {
  const counts = new Map([[a, 0], [b, 0]]);
  const track = (request: Request) => {
    if (!statusRequest(request)) return;
    const page = request.frame().page();
    counts.set(page, (counts.get(page) ?? 0) + 1);
    assert.equal(request.method(), 'GET');
    assert.equal(request.postData(), null);
  };
  const panel = (page: Page) => page.locator('#delivery-status');
  const content = (page: Page) => panel(page).locator('li').allTextContents();
  for (const page of [a, b]) page.on('request', track);
  try {
    for (const page of [a, b]) {
      assert.equal(page.url(), `${origin}/`);
      await page.getByText('Ready', { exact: true }).waitFor({ timeout: 7_000 });
      assert.equal(await page.getByRole('heading', { name: deliveryHeading, exact: true }).count(), 0);
      assert.equal(counts.get(page), 0);
    }
    for (const page of [a, b]) {
      await page.goto(`${origin}/sessions/${nativeId}`, { timeout: 7_000 });
      await page.getByRole('heading', { name: deliveryHeading, exact: true }).waitFor({ timeout: 5_000 });
      await panel(page).getByText(rows[1], { exact: true }).waitFor({ timeout: 7_000 });
      assert.deepEqual(await content(page), rows);
      assert.equal(await panel(page).locator('a, form, img, iframe').count(), 0);
      assert.deepEqual(await panel(page).getByRole('button').allTextContents(), ['Refresh status']);
      assert.equal(counts.get(page), 1);
    }
    const nextDetail = (page: Page) => page.waitForResponse(response =>
      response.url() === `${origin}/api/sessions/${nativeId}` && response.ok(), { timeout: 7_000 });
    await Promise.all([nextDetail(a), nextDetail(b)]);
    assert.equal(counts.get(a), 1);
    assert.equal(counts.get(b), 1);
    if (beforeRestart) {
      const refresh = a.getByRole('button', { name: 'Refresh status', exact: true });
      await refresh.click();
      await panel(a).getByText('Synthetic PR status unavailable', { exact: true }).waitFor({ timeout: 7_000 });
      assert.deepEqual(await content(a), []);
      assert.equal(counts.get(a), 2);
      assert.deepEqual(await content(b), rows);
      await nextDetail(a);
      assert.equal(counts.get(a), 2);
      assert.deepEqual(await content(a), []);
      await refresh.click();
      await panel(a).getByText(rows[1], { exact: true }).waitFor({ timeout: 7_000 });
      assert.equal(counts.get(a), 3);
      await a.goto(`${origin}/sessions/${importedId}`, { timeout: 7_000 });
      await panel(a).getByText('No synthetic PR status for this Session.', { exact: true }).waitFor({ timeout: 7_000 });
      assert.deepEqual(await content(a), []);
      assert.equal(counts.get(a), 4);
    }
  } finally {
    for (const page of [a, b]) page.off('request', track);
  }
}

export async function verifyArenaDeliveryAbsent(page: Page, id: string) {
  assert.equal(await page.getByRole('heading', { name: deliveryHeading, exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Refresh status', exact: true }).count(), 0);
  const result = await page.evaluate(async path => {
    const response = await fetch(path, { signal: AbortSignal.timeout(2_000) });
    return { status: response.status, data: await response.json() };
  }, deliveryPath(id));
  assert.deepEqual(result, { status: 404, data: { error: { code: 'invalid_request' } } });
}
