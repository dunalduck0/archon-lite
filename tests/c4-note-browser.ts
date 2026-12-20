import assert from 'node:assert/strict';
import type { Page } from 'playwright';

export const noteTitle = 'C4 %_ <img src=x onerror=alert(1)>';
export const noteOriginal = 'Original synthetic revision\n<em>literal</em>';
export const noteCurrent = 'Current synthetic revision\n<pre>literal</pre>';
export const noteRefused = 'ghp_' + 'S'.repeat(36);

export function noteRequest(page: Page, action: string, args: object) {
  return page.evaluate(async ({ action, args }) => {
    const response = await fetch(`/api/notes/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
      signal: AbortSignal.timeout(5_000),
    });
    return { code: response.status, data: await response.json() };
  }, { action, args });
}

function withholdReceipt(page: Page, action: string, status: number) {
  return page.evaluate(({ action, status }) => {
    const original = window.fetch.bind(window);
    let withheld = false;
    window.fetch = async (url, options) => {
      const result = await original(url, options);
      if (!withheld && url === `/api/notes/${action}` && options?.method === 'POST' && result.status === status) {
        withheld = true;
        throw new TypeError('Controlled missing response');
      }
      return result;
    };
  }, { action, status });
}

export async function showNote(page: Page) {
  await page.getByRole('heading', { name: 'Workspace notes' }).waitFor({ timeout: 7_000 });
  await page.getByLabel('Created by').selectOption('alice');
  await page.getByLabel('Contains').fill('%_');
  await page.getByRole('button', { name: 'Filter notes' }).click();
  await page.getByRole('button', { name: noteTitle, exact: true }).click({ timeout: 7_000 });
  await page.getByText(noteCurrent, { exact: true }).waitFor({ timeout: 7_000 });
  await page.getByRole('button', { name: 'Read history' }).click();
  for (let pageNumber = 0; pageNumber < 2; ++pageNumber) {
    await page.getByRole('button', { name: 'More revisions' }).click({ timeout: 7_000 });
  }
  await page.getByText(noteOriginal, { exact: true }).waitFor({ timeout: 7_000 });
  assert.equal(await page.locator('#note-history > li').count(), 50);
  assert.equal(await page.locator('#note-detail img, #note-detail em').count(), 0);
  return page.locator('#note-history').innerText();
}

export async function exerciseNotes(alice: Page, bob: Page) {
  const form = alice.locator('#note-create');
  const create = alice.getByRole('button', { name: 'Save note', exact: true });
  await alice.getByRole('heading', { name: 'Workspace notes' }).waitFor({ timeout: 7_000 });
  const fill = async (body: string) => {
    await form.getByLabel('Note title').fill(noteTitle);
    await form.getByLabel('Note body').fill(body);
  };
  await fill(noteRefused);
  await create.click();
  await alice.getByText('Note text refused.', { exact: true }).waitFor({ timeout: 7_000 });
  const creates: { requestId: string; title: string; body: string }[] = [];
  alice.on('request', request => {
    if (request.url().endsWith('/api/notes/create')) creates.push(request.postDataJSON());
  });
  // Read the committed status through the same pinned Edge connection; withhold
  // only delivery to the UI, not the request or the server-side commit.
  await withholdReceipt(alice, 'create', 201);
  await fill(noteOriginal);
  await create.click();
  await alice.getByText(/Note save not confirmed/).waitFor({ timeout: 7_000 });
  assert.equal(creates.length, 1);
  const [original] = creates;
  const independently = await noteRequest(bob, 'list', { creator: 'alice', query: '%_' });
  assert.equal(independently.code, 200);
  assert.equal(independently.data.items.length, 1);
  const [{ id }] = independently.data.items;
  assert.equal(independently.data.items[0].body, noteOriginal);
  assert.equal((await noteRequest(alice, 'create', { ...original, body: 'Conflicting text' })).code, 409);
  await alice.getByRole('button', { name: 'Resend same note' }).click();
  await alice.getByText('Note saved.', { exact: true }).waitFor({ timeout: 7_000 });
  assert.equal(creates.length, 3);
  assert.ok(JSON.stringify(creates[2]) === JSON.stringify(original), 'explicit resend kept the original key and text');
  await alice.getByRole('button', { name: noteTitle, exact: true }).click({ timeout: 7_000 });
  await alice.getByRole('button', { name: 'Edit note' }).click();
  const saveEdit = alice.getByRole('button', { name: 'Save revision' });
  const editBody = alice.getByLabel('Revised body');
  const edit = (prior: number, body: string) => noteRequest(alice, 'edit', { id, title: noteTitle, prior, body });
  assert.equal((await edit(1, 'Concurrent synthetic revision')).code, 200);
  await editBody.fill('Stale synthetic draft');
  await saveEdit.click();
  await alice.getByText(/Note changed; review/).waitFor({ timeout: 7_000 });
  assert.equal(await saveEdit.isVisible(), false);
  await alice.getByRole('button', { name: 'Edit note' }).click();
  await withholdReceipt(alice, 'edit', 200);
  await editBody.fill(noteCurrent);
  await saveEdit.click();
  await alice.getByText(/Revision not confirmed; review/).waitFor({ timeout: 7_000 });
  await alice.getByText(noteCurrent, { exact: true }).waitFor({ timeout: 7_000 });
  assert.equal(await saveEdit.isVisible(), false);
  for (let prior = 3; prior < 50; ++prior) assert.equal((await edit(prior, noteCurrent)).code, 200);
  await alice.getByRole('button', { name: 'Reload note' }).click();
  await alice.getByText(/Revision 50 · alice/).waitFor({ timeout: 7_000 });
  await alice.getByRole('button', { name: 'Edit note' }).click();
  await saveEdit.click();
  await alice.getByText('This note already has 50 revisions.', { exact: true }).waitFor({ timeout: 7_000 });
  await alice.getByRole('button', { name: 'Cancel edit' }).click();
  await fill('One note beyond capacity');
  await create.click();
  await alice.getByText('This workspace already has 1,000 notes.', { exact: true }).waitFor({ timeout: 7_000 });
  assert.equal((await noteRequest(bob, 'edit', { id, title: noteTitle, prior: 50, body: 'Bob cannot edit' })).code, 403);
  return id;
}
