import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Page, Request } from 'playwright';

export const artifactTitle = 'C4 <img src="/c4-artifact-image">';
export const artifactBody = ' \t<em>literal</em>\nhttps://example.invalid/c4-artifact-url\n/tmp/c4-artifact-path\n ';
export const artifactOtherTitle = 'Synthetic Bob artifact';
export const artifactOtherBody = 'Second synthetic artifact\n';
export const artifactRefused = '-----BEGIN OPENSSH PRIVATE KEY-----';
export const artifactCapacityId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

export function artifactRequest(page: Page, action: string, args: object) {
  return page.evaluate(async ({ action, args }) => {
    const response = await fetch(`/api/artifacts/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
      signal: AbortSignal.timeout(5_000),
    });
    return { code: response.status, data: await response.json() };
  }, { action, args });
}

function withholdReceipt(page: Page) {
  return page.evaluate(() => {
    const original = window.fetch.bind(window);
    let withheld = false;
    window.fetch = async (url, options) => {
      const result = await original(url, options);
      if (!withheld && url === '/api/artifacts/create' && options?.method === 'POST' && result.status === 201) {
        withheld = true;
        throw new TypeError('Controlled missing response');
      }
      return result;
    };
  });
}

export async function showArtifact(page: Page) {
  await page.getByRole('button', { name: 'Refresh artifacts' }).click({ timeout: 7_000 });
  await page.getByRole('button', { name: artifactTitle, exact: true }).click({ timeout: 7_000 });
  await page.waitForFunction(expected => document.querySelector('#artifact-body')?.textContent === expected,
    artifactBody, { timeout: 7_000 });
  assert.equal(await page.locator('#artifact-attribution').textContent(), 'Saved by alice');
  assert.equal(await page.locator('#artifact-detail img, #artifact-detail em, #artifact-detail a').count(), 0);
}

export async function exerciseArtifacts(alice: Page, bob: Page, sessionId: string, claim: () => Promise<void>) {
  const origin = new URL(alice.url()).origin;
  const countWrites: string[] = [];
  let escaped = 0;
  const check = (request: Request) => {
    if (request.url() === `${origin}/api/artifacts/create`) countWrites.push(request.postData() ?? '');
    if (/c4-artifact-(?:image|url|path)|\/turn$/.test(request.url())) escaped++;
  };
  const create = async (page: Page, title: string, body: string) => {
    await page.getByLabel('Artifact title').fill(title, { timeout: 7_000 });
    await page.getByLabel('Artifact text').fill(body);
    await page.getByRole('button', { name: 'Save artifact', exact: true }).click();
  };
  const notice = (page: Page, text: string | RegExp) =>
    page.getByText(text, { exact: typeof text === 'string' }).waitFor({ timeout: 7_000 });
  for (const page of [alice, bob]) page.on('request', check);
  try {
    await create(alice, artifactTitle, artifactRefused);
    await notice(alice, 'Artifact text refused.');
    await withholdReceipt(alice);
    await create(alice, artifactTitle, artifactBody);
    await notice(alice, /Artifact save not confirmed/);
    const independently = await artifactRequest(bob, 'list', { sessionId });
    const { id } = independently.data.items[0];
    assert.equal(typeof id, 'string');
    assert.equal(independently.code, 200);
    assert.equal(independently.data.items.length, 1);
    assert.ok(!Object.hasOwn(independently.data.items[0], 'body'));
    assert.equal(countWrites.length, 2);
    await alice.getByRole('button', { name: 'Resend same artifact' }).click();
    await notice(alice, 'Artifact saved.');
    assert.equal(countWrites.length, 3);
    assert.ok(countWrites[1] === countWrites[2], 'explicit resend kept original key and bytes');
    await claim();
    await showArtifact(bob);
    const imported = await bob.getByRole('link', { name: '<Renamed imported history>' }).getAttribute('href');
    const other = imported?.split('/').at(-1);
    assert.ok(other);
    assert.equal((await artifactRequest(bob, 'detail', { sessionId: other, id })).code, 404);
    assert.equal((await artifactRequest(bob, 'list', { sessionId: other, before: id })).code, 400);
    const fullLink = await bob.getByRole('link', { name: '<Native 🦔>' }).getAttribute('href');
    const full = fullLink?.split('/').at(-1);
    assert.ok(full);
    const tryCapacity = (target: string) =>
      artifactRequest(bob, 'create', { sessionId: target, requestId: randomUUID(), title: 'Synthetic overflow', body: 'Synthetic text' });
    assert.equal((await tryCapacity(full)).code, 409);
    await withholdReceipt(bob);
    await create(bob, artifactOtherTitle, artifactOtherBody);
    await notice(bob, /Artifact save not confirmed/);
    await bob.getByRole('button', { name: 'Discard artifact resend' }).click();
    assert.equal(await bob.getByRole('button', { name: 'Resend same artifact' }).isVisible(), false);
    assert.equal((await tryCapacity(other)).code, 409);
    const writesBeforeReload = countWrites.length;
    await bob.reload({ timeout: 7_000 });
    await showArtifact(bob);
    await bob.getByRole('button', { name: artifactOtherTitle, exact: true }).click();
    await bob.waitForFunction(expected => document.querySelector('#artifact-body')?.textContent === expected,
      artifactOtherBody, { timeout: 7_000 });
    assert.equal(await bob.locator('#artifact-attribution').textContent(), 'Saved by bob');
    assert.equal(countWrites.length, writesBeforeReload);
    for (const page of [alice, bob]) {
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    }
    assert.equal(escaped, 0);
    return id;
  } finally {
    for (const page of [alice, bob]) page.off('request', check);
  }
}
