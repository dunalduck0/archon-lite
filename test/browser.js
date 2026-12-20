import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { remote } from './remote.js';
import { withEdge } from './profile.js';

const url = 'https://192.168.1.55:4201';
const live = process.argv[2] === 'live';
let stage = 'Ubuntu startup';

async function open(page) {
  stage = 'Sessions readiness';
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  await page.getByRole('heading', { name: 'Sessions', exact: true }).waitFor();
}

async function submit(page, text) {
  await page.locator('textarea').fill(text);
  const response = page.waitForResponse(r => r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Send' }).click();
  assert.equal((await response).status(), 202);
  await page.locator('article .prompt').filter({ hasText: text }).last().waitFor();
}

async function answer(page, count) {
  const turn = page.locator('article').nth(count - 1);
  await turn.locator('.reply, .error').waitFor({ timeout: 110000 });
  if (await turn.locator('.error').count()) {
    const message = await turn.locator('.error').textContent();
    stage += message.includes('tools') ? ': unsafe tools' :
      message.includes('sign-in') ? ': check Copilot access' : ': generation failed';
    throw Error();
  }
  return turn.locator('.reply').textContent();
}

async function demonstrate(context, page, command, key) {
  assert.equal((await page.goto(url)).status(), 403);
  await context.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== url) return route.abort();
    return route.continue({ headers: { ...request.headers(), 'x-c2-key': key } });
  });
  await open(page);
  if (process.argv.includes('--force-failure')) {
    stage = 'forced cleanup';
    throw Error();
  }
  if (live) {
    const token = 'mint-' + randomUUID().slice(0, 8);
    stage = 'SDK first reply';
    await submit(page, `Remember the synthetic label ${token}. Reply with only OK.`);
    assert.ok((await answer(page, 1)).trim());
    console.log('SDK first reply: pass');
    stage = 'SDK recall';
    await submit(page, 'What synthetic label did I give you? Reply with the label alone.');
    assert.ok((await answer(page, 2)).includes(token));
    return;
  }
  stage = 'literal task and status';
  const nonce = randomUUID();
  const title = `<i>first</i> ${nonce}`;
  await submit(page, title);
  await page.getByText('running', { exact: true }).first().waitFor();
  await page.locator('nav time').waitFor();
  assert.equal(await page.locator('article i').count(), 0);
  await page.close();
  assert.equal(await command('verify ' + nonce), 'verified');
  assert.equal(await command('release'), 'released');
  stage = 'completion with no page open';
  assert.equal(await command('finished'), 'finished');
  page = await context.newPage();
  await open(page);
  stage = 'return to saved reply';
  await page.getByRole('link', { name: title }).click();
  assert.equal(await answer(page, 1), '<b>saved</b>');
  assert.equal(await page.locator('article b').count(), 0);
  stage = 'running and queued';
  await submit(page, 'pause');
  await page.locator('article').nth(1).getByText('running').waitFor();
  await submit(page, 'queued turn');
  await page.locator('article').nth(2).getByText('queued', { exact: true }).waitFor();
  await page.close();
  stage = 'restart';
  assert.equal(await command('restart'), 'restarted');
  page = await context.newPage();
  await open(page);
  stage = 'drain and deliberate retry';
  await page.getByRole('link', { name: title }).click();
  assert.equal(await answer(page, 3), 'queued turn: 1 after <b>saved</b>');
  await submit(page, 'fresh');
  assert.equal(await answer(page, 4), 'fresh: 2 after queued turn: 1 after <b>saved</b>');
  assert.equal(await page.getByText('interrupted', { exact: true }).count(), 1);
  assert.equal(await page.locator('article').count(), 4);
}

try {
  await remote(live ? 'live' : 'edge', async ({ send, receive }) => {
    const [state, key, pin] = (await receive()).split(' ');
    assert.ok(state === 'ready' && key?.length >= 32);
    function command(line) {
      send(line);
      return receive();
    }
    stage = 'disposable profile';
    await withEdge((context, page) => demonstrate(context, page, command, key), pin);
  });
  console.log(live ? 'SDK recall: pass' : 'Edge return and recovery: pass');
} catch {
  console.error(`${stage}: failed`);
  process.exitCode = 1;
}
