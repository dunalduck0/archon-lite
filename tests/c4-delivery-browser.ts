import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page, Request } from 'playwright';
import { importedId, nativeId } from './c4-upgrade-v04.ts';

export const deliveryHeading = 'Synthetic PR status — fixture only';
export const deliveryPath = (id: string) => `/api/sessions/${id}/delivery-status`;
export const simulationPath = (id: string) => `/api/sessions/${id}/delivery-simulation`;
const simulationRequest = (request: Request) => new URL(request.url()).pathname.endsWith('/delivery-simulation');
export const statusRequest = (request: Request) =>
  new URL(request.url()).pathname.endsWith('/delivery-status') || simulationRequest(request);
const statusOnly = 'demo-pr-34 — merged · test: passed';
const recorded = 'Simulated delivery recorded — no actual PR updated. Recorded head: demo-head-13.';
const refused = 'Simulated delivery refused. Refresh status before confirming again.';
const unknown = 'Simulated delivery outcome unknown. Refresh status before confirming again.';
const action = (page: Page) => page.getByRole('button', { name: 'Simulate delivery', exact: true });
type Tuple = { rowId: string; head: string; reference: string };

const direct = (page: Page, path: string, tuple: Tuple) => page.evaluate(async ({ path, tuple }) => {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tuple), signal: AbortSignal.timeout(2_000) });
  return { status: response.status, body: await response.json() };
}, { path, tuple });

async function pauseResponse(page: Page, url: string) {
  const cdp = await page.context().newCDPSession(page);
  const paused = Promise.withResolvers<{ requestId: string; responseStatusCode?: number }>();
  cdp.once('Fetch.requestPaused', paused.resolve);
  try {
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: url, requestStage: 'Response' }] });
  } catch (error) {
    await cdp.detach();
    throw error;
  }
  return {
    cdp,
    wait: () => Promise.race([paused.promise, delay(4_000, undefined, { ref: false }).then(() => {
      throw new Error('Pinned browser response not observed');
    })]),
    async close() {
      try { await cdp.send('Fetch.disable'); } finally { await cdp.detach(); }
    },
  };
}

export async function verifyDelivery(a: Page, b: Page, origin: string, prior?: Tuple) {
  const counts = new Map([[a, 0], [b, 0]]);
  const posts = new Map<Page, Tuple[]>([[a, []], [b, []]]);
  const track = (request: Request) => {
    if (!statusRequest(request)) return;
    const page = request.frame().page();
    if (simulationRequest(request)) {
      assert.equal(request.method(), 'POST');
      assert.equal(request.url(), `${origin}${simulationPath(nativeId)}`);
      posts.get(page)?.push(request.postDataJSON());
      return;
    }
    counts.set(page, (counts.get(page) ?? 0) + 1);
    assert.equal(request.method(), 'GET');
    assert.equal(request.postData(), null);
  };
  const panel = (page: Page) => page.locator('#delivery-status');
  const refresh = (page: Page) => panel(page).getByRole('button', { name: 'Refresh status', exact: true });
  const see = (page: Page, text: string, exact = true) => panel(page).getByText(text, { exact }).waitFor({ timeout: 7_000 });
  const confirm = async (head: number, accept: boolean) => {
    const dialog = a.waitForEvent('dialog', { timeout: 7_000 });
    const click = action(a).click({ timeout: 7_000 });
    void click.catch(() => {});
    const modal = await dialog;
    try {
      assert.equal(modal.type(), 'confirm');
      assert.equal(modal.message(), `Simulate delivery for Session ${nativeId}, row demo-pr-12, head demo-head-${head}? No actual PR updated.`);
    } finally {
      if (accept) await modal.accept();
      else await modal.dismiss();
    }
    await click;
  };
  const postUrl = `${origin}${simulationPath(nativeId)}`;
  const tupleAt = (index: number, head: number) => {
    const tuple = posts.get(a)?.[index];
    assert.ok(tuple);
    assert.deepEqual(Object.keys(tuple).sort(), ['head', 'reference', 'rowId']);
    assert.equal(tuple.rowId, 'demo-pr-12');
    assert.equal(tuple.head, `demo-head-${head}`);
    assert.match(tuple.reference, /^[A-Za-z0-9_-]{43}$/);
    return tuple;
  };
  for (const page of [a, b]) page.on('request', track);
  try {
    for (const page of [a, b]) {
      assert.equal(page.url(), `${origin}/`);
      await page.getByText('Ready', { exact: true }).waitFor({ timeout: 7_000 });
      assert.equal(await page.getByRole('heading', { name: deliveryHeading, exact: true }).count(), 0);
      assert.equal(counts.get(page), 0);
      assert.equal(posts.get(page)?.length, 0);
    }
    for (const page of [a, b]) {
      await page.goto(`${origin}/sessions/${nativeId}`, { timeout: 7_000 });
      await page.getByRole('heading', { name: deliveryHeading, exact: true }).waitFor({ timeout: 5_000 });
      await see(page, statusOnly);
      await see(page, `Current head: demo-head-${prior ? 13 : 12}`, false);
      assert.equal(await panel(page).locator('li').count(), 2);
      assert.equal(await panel(page).locator('a, form, img, iframe').count(), 0);
      assert.equal(await action(page).count(), page === a ? 1 : 0);
      assert.equal(await panel(page).getByText(recorded, { exact: true }).count(), 0);
      assert.equal(counts.get(page), 1);
    }
    const nextDetail = (page: Page) => page.waitForResponse(response =>
      response.url() === `${origin}/api/sessions/${nativeId}` && response.ok(), { timeout: 7_000 });
    await Promise.all([nextDetail(a), nextDetail(b)]);
    assert.equal(counts.get(a), 1);
    assert.equal(counts.get(b), 1);
    assert.equal(posts.get(a)?.length, 0);
    assert.equal(posts.get(b)?.length, 0);
    if (!prior) {
      await confirm(12, false);
      await nextDetail(a);
      assert.equal(posts.get(a)?.length, 0);
      await refresh(a).click();
      await see(a, 'Synthetic PR status unavailable');
      assert.equal(await panel(a).locator('li').count(), 0);
      assert.equal(counts.get(a), 2);
      assert.equal(await panel(b).locator('li').count(), 2);
      await nextDetail(a);
      assert.equal(counts.get(a), 2);
      assert.equal(await action(a).count(), 0);
      await refresh(a).click();
      await see(a, statusOnly);
      assert.equal(counts.get(a), 3);

      await confirm(12, true);
      await see(a, refused);
      assert.equal(await action(a).count(), 0);
      tupleAt(0, 12);
      await refresh(a).click();
      await see(a, 'Current head: demo-head-13', false);

      await a.route(postUrl, route => route.abort(), { times: 1 });
      await confirm(13, true);
      await see(a, unknown);
      assert.equal(await action(a).count(), 0);
      await refresh(a).click();
      await action(a).waitFor({ timeout: 7_000 });
      assert.equal(await panel(a).getByText(recorded, { exact: true }).count(), 0);

      const acknowledgment = await pauseResponse(a, postUrl);
      try {
        await confirm(13, true);
        const { requestId, responseStatusCode } = await acknowledgment.wait();
        assert.equal(responseStatusCode, 200, 'intercept only after the pinned browser request records');
        await acknowledgment.cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
      } finally {
        await acknowledgment.close();
      }
      await see(a, unknown);
      const confirmed = tupleAt(2, 13);
      assert.deepEqual(tupleAt(1, 13), confirmed, 'the interrupted request never recorded');
      assert.equal(await action(a).count(), 0);
      await refresh(a).click();
      await see(a, recorded);
      assert.equal(counts.get(a), 6);
      assert.equal(posts.get(a)?.length, 3, 'reconcile without another POST');
      assert.equal(await action(a).count(), 0);

      assert.deepEqual(await direct(a, simulationPath(nativeId), confirmed), { status: 200, body: {
        sessionId: nativeId, rowId: confirmed.rowId, head: confirmed.head,
        message: 'Simulated delivery recorded — no actual PR updated.',
      } });
      assert.equal((await direct(b, simulationPath(nativeId), confirmed)).status, 409);
      await refresh(b).click();
      await see(b, recorded);
      assert.equal(counts.get(b), 2);
      assert.equal(posts.get(b)?.length, 1);
      assert.equal(await action(b).count(), 0);
      await refresh(a).click();
      await see(a, 'Current head: demo-head-14', false);
      await see(a, recorded);
      assert.equal((await direct(a, simulationPath(nativeId), confirmed)).status, 409, 'stale duplicate');

      await a.goto(`${origin}/sessions/${importedId}`, { timeout: 7_000 });
      await see(a, 'No synthetic PR status for this Session.');
      assert.equal(await panel(a).locator('li').count(), 0);
      assert.equal(await action(a).count(), 0);
      assert.equal(counts.get(a), 8);
      assert.equal(posts.get(a)?.length, 5);
      return confirmed;
    } else {
      await see(a, 'Simulated receipts are in memory only. Earlier receipts cannot be recovered after an app restart.');
      const late = await pauseResponse(a, `${origin}${deliveryPath(nativeId)}`);
      try {
        await refresh(a).click();
        const { requestId, responseStatusCode } = await late.wait();
        assert.equal(responseStatusCode, 200, 'old view held a ready status after restart');
        await a.goto(`${origin}/sessions/${importedId}`, { timeout: 7_000 });
        await see(a, 'No synthetic PR status for this Session.');
        await late.cdp.send('Fetch.continueResponse', { requestId }).catch(() => {}); // Old navigation may cancel it.
      } finally {
        await late.close();
      }
      assert.equal(await action(a).count(), 0);
      assert.equal(await panel(a).locator('li').count(), 0);
      await a.goto(`${origin}/sessions/${nativeId}`, { timeout: 7_000 });
      await action(a).waitFor({ timeout: 7_000 });
      assert.equal((await direct(a, simulationPath(nativeId), prior)).status, 409);
      await confirm(13, true);
      await see(a, recorded);
      assert.notEqual(tupleAt(1, 13).reference, prior.reference);
      assert.equal(posts.get(a)?.length, 2);
      await refresh(b).click();
      await see(b, recorded);
      assert.equal(posts.get(b)?.length, 0);
    }
  } finally {
    for (const page of [a, b]) page.off('request', track);
  }
}

export async function verifyArenaDeliveryAbsent(page: Page, id: string) {
  assert.equal(await page.getByRole('heading', { name: deliveryHeading, exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Refresh status', exact: true }).count(), 0);
  assert.equal(await action(page).count(), 0);
  const result = await page.evaluate(async path => {
    const response = await fetch(path, { signal: AbortSignal.timeout(2_000) });
    return { status: response.status, data: await response.json() };
  }, deliveryPath(id));
  assert.deepEqual(result, { status: 404, data: { error: { code: 'invalid_request' } } });
  assert.deepEqual(await direct(page, simulationPath(id), { rowId: 'demo-pr-12', head: 'demo-head-12',
    reference: 'x'.repeat(43) }), { status: 404, body: { error: { code: 'invalid_request' } } });
}
