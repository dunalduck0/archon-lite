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

async function protect(context, page, key) {
  assert.equal((await page.goto(url)).status(), 403);
  await context.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== url) return route.abort();
    return route.continue({ headers: { ...request.headers(), 'x-c2-key': key } });
  });
  await open(page);
}

async function login(page, number) {
  await page.locator('#account').selectOption(`member-${number}`, { timeout: 5000 });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText(`Signed in as ${100 + number}`, { exact: true }).waitFor();
}

async function home(page, title) {
  stage = 'home orders';
  const orders = {
    'activity-desc': [title, 'Mike', 'Alpha', 'Zulu'],
    'activity-asc': ['Zulu', 'Alpha', 'Mike', title],
    'created-asc': [title, 'Zulu', 'Alpha', 'Mike'],
    'created-desc': ['Mike', 'Alpha', 'Zulu', title],
    'title-asc': [title, 'Alpha', 'Mike', 'Zulu'],
    'title-desc': ['Zulu', 'Mike', 'Alpha', title]
  };
  const titles = () => page.locator('nav .title').allTextContents();
  assert.deepEqual(await titles(), orders['activity-desc']);
  for (const [order, expected] of Object.entries(orders)) {
    await page.locator('#sort').selectOption(order);
    assert.deepEqual(await titles(), expected);
  }
  stage = 'participant and creator filters';
  await page.locator('#participant').selectOption('102');
  assert.deepEqual(await titles(), ['Zulu', title]);
  await page.locator('#creator').selectOption('101');
  assert.deepEqual(await titles(), [title]);
  await page.reload();
  await page.locator('nav a').first().waitFor();
  assert.deepEqual(await titles(), [title]);
  await page.locator('#creator').selectOption('102');
  assert.deepEqual(await titles(), ['Zulu']);
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#creator').value === '101');
  assert.deepEqual(await titles(), [title]);
  assert.equal(await page.locator('#participant').inputValue(), '102');
  stage = 'theme and layout';
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const [theme, scheme] of [['system', 'dark'], ['light', 'light'], ['dark', 'dark']]) {
    await page.locator('#theme').selectOption(theme);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), scheme);
  }
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('nav a').first().click();
    await page.locator('#claim').click({ trial: true });
  }
}

async function demonstrate(context, page, command, peer) {
  if (!live) {
    stage = 'separate sign-ins';
    await login(page, 1);
    assert.equal(await peer.locator('nav a').count(), 0);
    await login(peer, 2);
  }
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
  stage = 'first running status';
  await page.getByText('running', { exact: true }).first().waitFor();
  await page.locator('nav time').waitFor();
  assert.equal(await page.locator('article i').count(), 0);
  stage = 'peer reads literal title';
  await peer.getByRole('link', { name: title }).click();
  await peer.getByText('Author 101', { exact: true }).waitFor();
  await page.close();
  assert.equal(await command('verify ' + nonce), 'verified');
  assert.equal(await command('release'), 'released');
  stage = 'completion with author disconnected';
  assert.equal(await command('finished'), 'finished');
  page = await context.newPage();
  await open(page);
  stage = 'return profile identity';
  if (await page.locator('#account').or(page.locator('#identity')).filter({ visible: true }).first()
    .evaluate(node => node.id) === 'account') await login(page, 1);
  stage = 'return to saved reply';
  await page.getByRole('link', { name: title }).click();
  stage = 'literal saved reply';
  assert.equal(await answer(page, 1), '<b>saved</b>');
  assert.equal(await page.locator('article b').count(), 0);
  stage = 'distinct home data';
  for (const [owner, text] of [[peer, 'Zulu'], [page, 'Alpha'], [page, 'Mike']]) {
    stage = `create ${text}`;
    await owner.locator('.new').click();
    await submit(owner, text);
    await answer(owner, 1);
  }
  stage = 'claim without submission';
  await peer.getByRole('link', { name: 'Mike' }).click();
  await peer.locator('#claim').click();
  await peer.getByText('Holder 102', { exact: true }).first().waitFor();
  await page.getByRole('link', { name: title }).click();
  await peer.getByRole('link', { name: title }).click();
  stage = 'running and queued';
  await submit(page, 'pause');
  await page.locator('article').nth(1).getByText('running').waitFor();
  await peer.locator('#claim').click();
  await submit(peer, 'queued turn');
  await page.locator('article').nth(2).getByText('queued', { exact: true }).waitFor();
  await page.getByText('Queue · 1', { exact: true }).waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Stop' }).waitFor();
  assert.equal(await peer.locator('article button').count(), 0);
  assert.ok(await page.locator('textarea').isDisabled());
  assert.equal(await command('authors'), 'verified');
  stage = 'sign-out during polling';
  const logout = peer.waitForResponse(response => response.url() === url + '/logout');
  await peer.locator('#logout').click();
  assert.equal((await logout).status(), 200);
  await peer.locator('#account').waitFor();
  await peer.waitForTimeout(900);
  assert.equal(await peer.locator('article, nav a').count(), 0);
  assert.equal(await peer.evaluate(async () => (await fetch('/runs')).status), 401);
  await page.close();
  stage = 'restart';
  assert.equal(await command('restart'), 'restarted');
  page = await context.newPage();
  await open(page);
  await login(page, 1);
  await login(peer, 2);
  stage = 'blocker and author-only stop';
  await page.getByRole('link', { name: title }).click();
  await peer.getByRole('link', { name: title }).click();
  for (const profile of [page, peer]) {
    await profile.getByText(/Last confirmed step: task accepted/).waitFor();
    await profile.getByText(/result unknown. Stop to release/).waitFor();
    await profile.getByText('Queue · 1', { exact: true }).waitFor();
  }
  assert.equal(await command('blocked'), 'verified');
  assert.equal(await peer.locator('article button').count(), 0);
  await page.getByRole('button', { name: 'Stop' }).click();
  assert.equal(await answer(page, 3), '102 queued turn: 1 after <b>saved</b>');
  assert.equal(await command('stopped'), 'verified');
  stage = 'author-only resume';
  await peer.getByText('stopped', { exact: true }).waitFor();
  assert.equal(await peer.locator('article button').count(), 0);
  await page.getByRole('button', { name: 'Resume' }).click();
  await peer.getByText('Which detail?', { exact: true }).waitFor();
  assert.equal(await command('waiting'), 'verified');
  stage = 'reconnect to shared question';
  await page.reload();
  await peer.reload();
  for (const profile of [page, peer]) await profile.getByText('Which detail?', { exact: true }).waitFor();
  assert.equal(await peer.locator('article button, article input').count(), 0);
  await page.getByLabel('Your answer').fill('<u>blue</u>');
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  assert.equal(await answer(peer, 2), '101: <u>blue</u>');
  await peer.getByText('Answer: <u>blue</u>', { exact: true }).waitFor();
  assert.equal(await peer.locator('article u').count(), 0);
  assert.equal(await command('answered'), 'verified');
  await submit(peer, 'fresh');
  assert.equal(await answer(page, 4), '102 fresh: 3 after 102 queued turn: 1 after <b>saved</b>');
  assert.equal(await page.locator('article').count(), 4);
  await home(page, title);
  stage = 'shared decision and literal note';
  assert.equal(await command('decisions'), 'ready');
  await page.locator('.new').click();
  await submit(page, 'Save decision');
  assert.equal(await answer(page, 1), 'Saved');
  const source = new URL(page.url()).hash.slice(1);
  await peer.getByRole('link', { name: 'Save decision' }).click();
  await peer.locator('#claim').click();
  await page.locator('#holder').filter({ hasText: 'Holder 102' }).waitFor();
  for (const profile of [page, peer]) {
    await profile.reload();
    await profile.locator('.note').waitFor();
    assert.equal(await profile.locator('.note').textContent(), 'Agent note · 101: <b>Blue</b> token=[redacted]');
    assert.equal(await profile.locator('.note b').count(), 0);
    assert.doesNotMatch(await profile.locator('body').innerText(), /canaryFirst/);
  }
  await peer.locator('.new').click();
  await submit(peer, 'Recall decision');
  await answer(peer, 1);
  await peer.reload();
  assert.equal(await answer(peer, 1), `<b>Blue</b> token=[redacted] by 101 from ${source}`);
  assert.equal(await command('sourced'), 'verified');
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
    await withEdge(async (context, page) => {
      await protect(context, page, key);
      if (live) return demonstrate(context, page, command);
      await page.evaluate(() => localStorage.profile = 'first');
      await withEdge(async (other, peer) => {
        await protect(other, peer, key);
        stage = 'profile isolation';
        assert.equal(await peer.evaluate(() => localStorage.profile), undefined);
        await peer.evaluate(() => localStorage.profile = 'second');
        assert.equal(await page.evaluate(() => localStorage.profile), 'first');
        console.log('Two protected profiles, header rejection and isolation: pass');
        await demonstrate(context, page, command, peer);
      }, pin);
    }, pin);
  });
  console.log(live ? 'SDK recall: pass' : 'Edge return and recovery: pass');
} catch (error) {
  const reason = error.name === 'TimeoutError' ? 'timeout' :
    error.code === 'ERR_ASSERTION' ? 'assertion' :
    error.message.includes('strict mode violation') ? 'ambiguous locator' : 'failed';
  console.error(`${stage}: ${reason}`);
  process.exitCode = 1;
}
