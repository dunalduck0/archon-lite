import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { remote } from './remote.js';
import { protectNative, routedTabs, withEdge } from './profile.js';
import { deploy, manage, probe, restart, review, teardown } from './deploy.js';

const url = 'https://192.168.1.55:4201';
const live = process.argv[2] === 'live';
let stage = 'Ubuntu startup';
const attempts = [];
let watching = false;
let writes = 0;

async function open(page) {
  stage = 'Sessions readiness';
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  await page.getByRole('heading', { name: 'Sessions', exact: true }).waitFor();
}

async function submit(page, text, displayed = text) {
  await page.locator('textarea').fill(text);
  const response = page.waitForResponse(r => r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Send' }).click();
  const accepted = await response;
  assert.equal(accepted.status(), 202);
  await page.locator('article .prompt').filter({ hasText: displayed }).last().waitFor();
  const row = await accepted.json();
  if (live) {
    assert.equal(row.text, text);
    assert.equal(row.requestId, accepted.request().postDataJSON().requestId);
  }
  return row;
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
  if (!live) await routedTabs(context);
  await context.addInitScript(() => {
    requestAnimationFrame(function beforePaint() {
      if (!document.body) return requestAnimationFrame(beforePaint);
      window.firstTheme = document.documentElement.dataset.theme;
    });
  });
  if (live) await protectNative(context, url, key);
  else await context.route('**/*', route => {
    const request = route.request();
    if (watching && request.method() !== 'GET') writes++;
    if (new URL(request.url()).origin !== url) {
      attempts.push([request.url(), Object.hasOwn(request.headers(), 'x-c2-key')]);
      return route.abort();
    }
    return route.continue({ headers: { ...request.headers(), 'x-c2-key': key } });
  });
  await open(page);
  if (live) console.log('Unkeyed 403 and pinned protected Sessions 200: pass');
}

async function login(page, number) {
  await page.locator('#account').selectOption(`member-${number}`, { timeout: 5000 });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText(`Signed in as ${100 + number}`, { exact: true }).waitFor();
}

async function contrast(page, selector) {
  const ratio = await page.locator(selector).first().evaluate(node => {
    const brightness = color => {
      const [r,g,b] = color.match(/\d+/g).map(value => {
        const c = Number(value) / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      return .2126*r + .7152*g + .0722*b;
    };
    let parent = node;
    while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
    const a = brightness(getComputedStyle(node).color);
    const b = brightness(getComputedStyle(parent).backgroundColor);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  });
  assert.ok(ratio >= 4.5);
}

async function checkTrees(profiles) {
  async function tab(page, link) {
    const opened = page.context().waitForEvent('page', { timeout: 6000 });
    await link.click();
    const result = await opened;
    await result.waitForLoadState();
    return result;
  }

  async function inspect(page) {
    const tree = page.locator('#tree');
    const link = name => tree.getByRole('link', { name, exact: true });
    stage = 'tree metadata';
    await link('report-2.md').waitFor();
    assert.match(await link('report.md').getAttribute('title'), /^Author 101 · \d{4}-.*Z$/);
    assert.match(await link('report-2.md').getAttribute('title'), /^Author 102 · \d{4}-.*Z$/);
    assert.equal(await tree.locator('span').getByText('opaque.bin').count(), 1);
    assert.equal(await link('opaque.bin').count(), 0);
    assert.equal(await tree.locator(':scope > :not(details,a,span)').count(), 0);
    assert.equal(await link('example.js').isVisible(), false);
    await tree.locator('summary').click();
    stage = 'highlighted text';
    const js = await tab(page, link('example.js'));
    assert.equal(await js.locator('.hljs-keyword').textContent(), 'const');
    const palettes = new Set();
    for (const theme of ['dark','light']) {
      await page.evaluate(value => localStorage.theme = value, theme);
      await js.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
      await contrast(js, '.hljs-keyword');
      palettes.add(await js.locator('.hljs-keyword').evaluate(node => getComputedStyle(node).color));
      await js.reload();
      assert.equal(await js.locator('html').getAttribute('data-theme'), theme);
      await js.waitForFunction(value => window.firstTheme === value, theme, { timeout: 3000 });
    }
    assert.equal(palettes.size, 2);
    await page.evaluate(() => localStorage.theme = 'system');
    await js.close();
    stage = 'picture';
    const image = await tab(page, link('picture.png'));
    assert.equal(await image.locator('img').evaluate(node => node.naturalWidth), 1);
    await image.close();
    stage = 'Markdown preview and code';
    const report = await tab(page, link('report.md'));
    assert.equal(report.url(), `${url}/sessions/${new URL(page.url()).hash.slice(1)}/files/report.md`);
    assert.equal(await report.locator('section h1').textContent(), 'Report 101');
    await report.getByText('Code', { exact: true }).click();
    assert.ok((await report.locator('pre').innerText()).includes('password=fileCanary101'));
    await report.getByText('Preview', { exact: true }).click();
    assert.ok(await report.locator('section').isVisible());
    await report.close();
    stage = 'static preview isolation';
    const html = await tab(page, link('page.html'));
    const frame = html.frameLocator('iframe');
    assert.equal(await frame.locator('h2').textContent(), 'Static');
    assert.equal(await frame.locator('script,form,input,img,link,meta[http-equiv=refresh]').count(), 0);
    assert.equal(await frame.locator('a').count(), 2);
    assert.ok(await html.locator('iframe').evaluate(node => node.contentDocument === null &&
      !['allow-scripts', 'allow-forms', 'allow-same-origin'].some(value => node.sandbox.contains(value))));
    assert.match(await frame.locator('meta').getAttribute('content'), /default-src 'none'/);
    await html.getByText('Code', { exact: true }).click();
    assert.ok((await html.locator('pre').innerText()).includes('<script>'));
    await html.getByText('Preview', { exact: true }).click();
    assert.deepEqual(attempts, []);
    stage = 'cross-Session preview tab';
    const cross = await tab(html, frame.getByText('Across'));
    stage = 'cross-Session address';
    assert.equal(cross.url(), url + await frame.getByText('Across').getAttribute('href'));
    stage = 'cross-Session destination';
    await cross.locator('section h1').filter({ hasText: 'Report 102' }).waitFor({ timeout: 4000 });
    await cross.close();
    stage = 'deliberate public navigation';
    const publicTab = await tab(html, frame.getByText('Public'));
    assert.deepEqual(attempts.splice(0), [['https://public.invalid/', false]]);
    await publicTab.close();
    await html.close();
  }
  for (const profile of profiles) {
    await inspect(profile);
    await profile.locator('#files').click();
  }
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
  assert.deepEqual(await page.locator('nav a').filter({ hasText: 'Mike' }).locator('.avatar').allTextContents(), ['101']);
  await page.locator('#participant').selectOption('me', { timeout: 3000 });
  await page.locator('#creator').selectOption('me');
  assert.deepEqual(await titles(), ['Mike','Alpha',title]);
  const sibling = await page.context().newPage();
  await sibling.goto(page.url());
  await sibling.locator('nav a').first().waitFor();
  assert.deepEqual(await sibling.locator('nav .title').allTextContents(), ['Mike','Alpha',title]);
  await page.locator('#creator').selectOption('');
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
  await page.locator('#profile summary').click();
  await page.emulateMedia({ colorScheme: 'dark' });
  for (const [theme, scheme] of [['system', 'dark'], ['light', 'light'], ['dark', 'dark']]) {
    await page.locator('#theme').selectOption(theme);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), scheme);
    await sibling.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    await contrast(page, 'nav time');
    await contrast(page, '.avatar');
  }
  await sibling.close();
  await page.reload();
  await page.locator('nav a').first().waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.evaluate(() => window.firstTheme), 'dark');
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 360) {
      await page.locator('nav').waitFor({ state: 'hidden' });
      await page.locator('#toggle').click();
    }
    await page.locator('nav').waitFor();
    await page.locator('#toggle').click();
    assert.equal(await page.locator('nav').isVisible(), false);
    await page.locator('#toggle').click();
    await page.locator('nav a').first().click();
    await page.locator('#claim').click({ trial: true });
  }
}

async function bookmarkedHome(context, page, first, rows, command) {
  stage = 'wide New session and committed list';
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.new').click();
  await page.locator('#directory').waitFor();
  await page.getByRole('heading', { name: 'New session' }).waitFor();
  assert.equal(await page.locator('#heading').innerText(), 'New session');
  stage = 'second committed session';
  const other = await submit(page, 'Answer with only OK.');
  assert.ok((await answer(page, 1)).trim());
  const savedRows = JSON.parse(await command(`history ${other.sessionId}`));
  assert.equal(savedRows.length, 1);
  const [saved] = savedRows;
  assert.deepEqual([saved.requestId, saved.text], [other.requestId, other.text]);
  assert.notEqual(first.sessionId, other.sessionId);
  await page.locator('.new').click();
  stage = 'wide home ordering';
  const titles = () => page.locator('#sessions .title').allTextContents();
  await page.locator('#sessions a').nth(1).waitFor();
  assert.deepEqual(await titles(), [other.text, first.text]);
  assert.ok(await page.evaluate(() => document.querySelector('form').getBoundingClientRect().bottom <=
    document.querySelector('#sessions').getBoundingClientRect().top));
  await page.locator('#toggle').click();
  stage = 'sidebar-independent filters';
  assert.equal(await page.locator('nav').isVisible(), false);
  assert.equal(await page.locator('#sessions').isVisible(), true);
  await page.locator('#sort').selectOption('created-asc');
  await page.locator('#creator').selectOption('me');
  await page.locator('#participant').selectOption('me');
  const bookmark = page.url();
  assert.deepEqual(Object.fromEntries(new URL(bookmark).searchParams),
    { sort: 'created-asc', creator: 'me', participant: 'me' });
  assert.deepEqual(await titles(), [first.text, other.text]);
  stage = 'compact bookmark';
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('about:blank');
  await page.goto(bookmark);
  await page.locator('#sessions a').nth(1).waitFor();
  assert.deepEqual(await titles(), [first.text, other.text]);
  assert.equal(await page.locator('nav').isVisible(), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('aside').offsetHeight < 100 && document.querySelector('main').offsetWidth === innerWidth));
  await page.locator('#toggle').click();
  await page.locator('#profile summary').click();
  assert.equal(await page.locator('#identity').innerText(), 'Signed in as live');
  assert.equal(await page.locator('#theme').inputValue(), 'system');
  assert.equal(await page.locator('#logout').isVisible(), false);
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), colorScheme);
  }
  await page.locator('#toggle').click();
  console.log('Wide composer, two sessions, combined Me bookmark, compact column and System: pass');
  stage = 'native protected history';
  const link = page.locator(`#sessions a[href="#${first.sessionId}"]`);
  assert.match(await link.innerText(), /Creator live/);
  assert.equal(await link.locator('.avatar').innerText(), 'live');
  assert.equal(await link.locator('.mark').innerText(), 'finished');
  const latest = rows.at(-1).activity;
  assert.ok(Date.parse(latest) >= Date.parse(rows[0].activity));
  assert.equal(await link.locator('time').innerText(), latest.replace('T',' ').replace('Z',' UTC'));
  await page.evaluate(() => {
    for (const type of ['contextmenu', 'auxclick']) {
      window.addEventListener(type, event => { window[type] = event.defaultPrevented; }, { once: true });
    }
  });
  await link.click({ button: 'right' });
  assert.equal(await page.evaluate(() => window.contextmenu), false);
  await page.keyboard.press('Escape');
  const [tab] = await Promise.all([context.waitForEvent('page'), link.click({ button: 'middle' })]);
  assert.equal(await page.evaluate(() => window.auxclick), false);
  await tab.locator('article .reply').nth(1).waitFor({ timeout: 10000 });
  assert.equal(tab.url(), new URL('#' + first.sessionId, bookmark).href);
  const history = await tab.locator('article .prompt, article .reply').allTextContents();
  assert.deepEqual(history.map(text => text.trim()), rows.flatMap(row => [row.text, row.reply.trim()]));
  assert.equal(await tab.locator('nav a[aria-current] time').getAttribute('datetime'), latest);
  console.log('Native middle-click reopened ordered PostgreSQL history and UTC activity');
  stage = 'cross-tab palette and first paint';
  await page.locator('#toggle').click();
  for (const theme of ['dark','light']) {
    await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
    await page.locator('#theme').selectOption(theme);
    await tab.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    await tab.reload();
    await tab.waitForFunction(value => window.firstTheme === value, theme);
    await tab.locator('article .reply').nth(1).waitFor();
    assert.equal(await tab.evaluate(() => getComputedStyle(document.documentElement).colorScheme), theme);
    for (const selector of ['.title','small','time','.avatar','.mark']) await contrast(page, '#sessions ' + selector);
    for (const selector of ['.prompt','.reply','button']) await contrast(tab, selector);
  }
  console.log('Persistent Light/Dark first paint, tab sync and AA samples: pass');
}

async function demonstrate(context, page, command, peer) {
  if (!live) {
    stage = 'separate sign-ins';
    assert.equal(await page.evaluate(async () => (await fetch('/runs')).status), 401);
    await page.locator('#account').waitFor();
    assert.match(await page.locator('#login').innerText(), /Simulated GitHub/);
    assert.equal(await page.locator('#theme').inputValue(), 'system');
    for (const colorScheme of ['dark','light']) {
      await page.emulateMedia({ colorScheme });
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), colorScheme);
    }
    await login(page, 1);
    assert.equal(await peer.locator('nav a').count(), 0);
    await login(peer, 2);
  }
  if (process.argv.includes('--force-failure')) {
    stage = 'forced cleanup';
    throw Error();
  }
  if (!live) {
    stage = 'popup and foreign request control';
    const popup = context.waitForEvent('page');
    await page.evaluate(() => window.open('about:blank', '_blank', 'noopener'));
    await (await popup).close();
    const probe = await context.newPage();
    await probe.goto('https://control.invalid/').catch(() => {});
    await probe.close();
    assert.deepEqual(attempts.splice(0), [['https://control.invalid/', false]]);
    console.log('Popup and aborted request without key: pass');
  }
  if (live) {
    const token = 'mint-' + randomUUID().slice(0, 8);
    stage = 'SDK first reply';
    const first = await submit(page, `Remember the synthetic label ${token}. Reply with only OK.`);
    assert.ok((await answer(page, 1)).trim());
    console.log('SDK first reply: pass');
    stage = 'SDK recall';
    const second = await submit(page, 'What synthetic label did I give you? Reply with the label alone.');
    assert.ok((await answer(page, 2)).includes(token));
    stage = 'PostgreSQL committed history';
    const rows = JSON.parse(await command(`history ${first.sessionId}`));
    assert.deepEqual(rows.map(({ requestId, sessionId, text }) => [requestId, sessionId, text]),
      [first, second].map(row => [row.requestId, row.sessionId, row.text]));
    console.log('Two accepted requests, session and text matched PostgreSQL');
    return bookmarkedHome(context, page, first, rows, command);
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
  await peer.locator('nav').getByRole('link', { name: title }).click();
  await peer.getByText('Author 101', { exact: true }).waitFor();
  stage = 'live tree while running';
  for (const profile of [page, peer]) await profile.locator('#files').click();
  assert.equal(await command('verify ' + nonce), 'verified');
  assert.equal(await command('files 101'), 'added');
  for (const profile of [page, peer]) await profile.locator('#tree').getByText('report.md').waitFor();
  await page.close();
  assert.equal(await command('release'), 'released');
  stage = 'completion with author disconnected';
  assert.equal(await command('finished'), 'finished');
  page = await context.newPage();
  await open(page);
  stage = 'return profile identity';
  if (await page.locator('#account').or(page.locator('#identity')).filter({ visible: true }).first()
    .evaluate(node => node.id) === 'account') await login(page, 1);
  stage = 'return to saved reply';
  await page.locator('nav').getByRole('link', { name: title }).click();
  stage = 'literal saved reply';
  assert.equal(await answer(page, 1), '<b>saved</b>');
  assert.equal(await page.locator('article b').count(), 0);
  stage = 'distinct home data';
  for (const [owner, text] of [[peer, 'Zulu'], [page, 'Alpha'], [page, 'Mike']]) {
    stage = `create ${text}`;
    await owner.locator('.new').click();
    await submit(owner, text);
    await answer(owner, 1);
    if (text === 'Zulu') {
      assert.equal(await command('files 102'), 'added');
      await owner.locator('#files').click();
      await owner.locator('#tree').getByText('report.md').waitFor();
    }
  }
  stage = 'claim without submission';
  await peer.getByRole('link', { name: 'Mike' }).click();
  await peer.locator('#claim').click();
  await peer.getByText('Holder 102', { exact: true }).first().waitFor();
  await page.locator('nav').getByRole('link', { name: title }).click();
  await peer.locator('nav').getByRole('link', { name: title }).click();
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
  await peer.locator('#files').click();
  const [openReport] = await Promise.all([
    peer.context().waitForEvent('page'),
    peer.locator('#tree').getByText('report.md').click()
  ]);
  await openReport.locator('section h1').waitFor();
  const logout = peer.waitForResponse(response => response.url() === url + '/logout');
  await peer.locator('#profile summary').click();
  await peer.locator('#logout').click();
  assert.equal((await logout).status(), 200);
  await peer.locator('#account').waitFor();
  await peer.waitForTimeout(900);
  assert.equal(await peer.locator('article, nav a, #sessions *, #tree *').count(), 0);
  await openReport.locator('main').waitFor({ state: 'detached', timeout: 5000 });
  await openReport.close();
  assert.equal(await peer.evaluate(async () => (await fetch('/runs')).status), 401);
  await page.close();
  stage = 'restart';
  assert.equal(await command('restart'), 'restarted');
  page = await context.newPage();
  await open(page);
  await login(page, 1);
  await login(peer, 2);
  stage = 'blocker and author-only stop';
  await page.locator('nav').getByRole('link', { name: title }).click();
  await peer.locator('nav').getByRole('link', { name: title }).click();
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
  stage = 'merged live tree after recovery';
  for (const profile of [page, peer]) await profile.locator('#files').click();
  stage = 'add second report';
  assert.equal(await command('files 102'), 'added');
  stage = 'snapshot';
  assert.equal(await command('snapshot'), 'saved');
  watching = true;
  await checkTrees([page, peer]);
  watching = false;
  assert.equal(writes, 0);
  assert.equal(await command('unchanged'), 'verified');
  console.log('Two live trees, isolated previews, tabs and unchanged PostgreSQL records: pass');
  stage = 'author-only resume';
  await peer.getByText('stopped', { exact: true }).waitFor();
  assert.equal(await peer.locator('article button').count(), 0);
  await page.getByRole('button', { name: 'Resume' }).click();
  await peer.getByText('Which detail?', { exact: true }).waitFor();
  assert.equal(await command('waiting'), 'verified');
  stage = 'reconnect to shared question';
  assert.equal(await command('deny-copilot'), 'ready');
  await page.reload();
  await peer.reload();
  for (const profile of [page, peer]) await profile.getByText('Which detail?', { exact: true }).waitFor();
  assert.equal(await peer.locator('article button, article input').count(), 0);
  await page.getByLabel('Your answer').fill('<u>blue</u>');
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  for (const profile of [page, peer]) await profile.getByText(/Copilot denied.*Restore/).waitFor();
  assert.equal(await peer.locator('article button').count(), 0);
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.getByText(/Copilot denied.*Restore/).waitFor();
  await page.getByRole('button', { name: 'Stop' }).click();
  assert.equal(await command('restore-copilot'), 'ready');
  await page.getByRole('button', { name: 'Resume' }).click();
  stage = 'restored continuation reaches both profiles';
  await page.locator('article').nth(1).locator('.reply').waitFor();
  assert.equal(await answer(page, 2), '101: <u>blue</u>');
  await peer.locator('article').nth(1).locator('.reply').waitFor();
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
  await peer.locator('nav').getByRole('link', { name: 'Save decision' }).click();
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
  stage = 'checked conversation Markdown';
  await peer.locator('.new').click();
  await submit(peer, '**Checked** token=canaryFirst', 'Checked token=[redacted]');
  await peer.locator('.prompt strong').waitFor({ timeout: 3000 });
  stage = 'peer Markdown after reconnect';
  await page.goto(peer.url());
  for (const profile of [page, peer]) {
    await profile.locator('.prompt strong').waitFor();
    assert.ok(!(await profile.locator('body').innerText()).includes('canaryFirst'));
  }
  for (const repository of ['sample', 'broken-test']) {
    stage = `repository selection ${repository}`;
    await page.locator('.new').click();
    stage = `repository catalog ${repository}`;
    await page.locator('#repository').selectOption(repository, { timeout: 5000 });
    stage = `repository submit ${repository}`;
    await submit(page, `Verify ${repository}`);
    stage = `repository claim ${repository}`;
    await peer.goto(page.url());
    await peer.locator('#claim').click();
    stage = `repository holder ${repository}`;
    await page.locator('#holder').filter({ hasText: 'Holder 102' }).waitFor();
    stage = `repository reconnect ${repository}`;
    const passed = repository === 'sample';
    for (const profile of [page, peer]) {
      await profile.reload();
      await profile.locator('.verification').filter({
        hasText: `${repository} · value.txt · build passed · test ${passed ? 'passed' : 'failed'}`
      }).waitFor();
      await profile.getByText(passed ? 'Verified: build and test passed.' :
        'test failed. Review the edits and submit again.', { exact: true }).waitFor();
      await profile.locator('#files').click();
      assert.deepEqual(await profile.evaluate(async () =>
        (await fetch(`/sessions/${location.hash.slice(1)}/files`)).json()), []);
      assert.doesNotMatch(await profile.locator('body').innerText(), /editCanary|All checks passed!/);
    }
    assert.equal(await command(`target ${repository}`), 'verified');
  }
  console.log('PostgreSQL-confirmed handoffs, retained edits, verified pass and checked failure: pass');
  stage = 'delivery opt-in and empty header';
  for (const profile of [page, peer]) assert.equal(await profile.locator('#prs').isVisible(), false);
  await page.locator('.new').click();
  async function deliver(profile, title) {
    await profile.locator('#repository').selectOption('sample');
    await profile.locator('#delivery').check({ timeout: 5000 });
    await submit(profile, title);
  }
  await deliver(page, 'First delivery');
  await peer.goto(page.url());
  await peer.locator('#claim').click();
  await page.locator('#holder').filter({ hasText: 'Holder 102' }).waitFor();
  stage = 'live simulated PR wait';
  for (const profile of [page, peer]) {
    await profile.locator('#prs summary').filter({ hasText: 'PRs (1) · pending' }).click();
    await profile.locator('#prs p').filter({ hasText: 'First delivery' }).waitFor();
    assert.equal(await profile.getByRole('button', { name: 'Answer' }).count(), 0);
  }
  stage = 'handoff repair and pending approval';
  assert.equal(await command('repair'), 'verified');
  for (const profile of [page, peer])
    await profile.locator('#prs p').filter({ hasText: 'Attempts 1/3' }).filter({ hasText: 'Waiting for checks' }).waitFor();
  assert.equal(await command('pending'), 'verified');
  for (const profile of [page, peer])
    await profile.locator('#prs p').filter({ hasText: 'Waiting for approval' }).waitFor();
  assert.equal(await command('approve'), 'verified');
  for (const profile of [page, peer])
    await profile.locator('#prs summary').filter({ hasText: 'PRs (1) · merged' }).waitFor();
  await deliver(peer, 'Second delivery');
  stage = 'live multiple PRs and simulated blocker';
  for (const profile of [page, peer])
    await profile.locator('#prs summary').filter({ hasText: 'PRs (2) · pending' }).waitFor();
  assert.equal(await command('outside'), 'verified');
  for (const profile of [page, peer])
    await profile.locator('#prs summary').filter({ hasText: 'PRs (2) · blocked' }).waitFor();
  const heads = JSON.parse(await command('deliveries'));
  stage = 'reconnected PR details';
  for (const profile of [page, peer]) {
    await profile.reload();
    await profile.locator('#prs summary').filter({ hasText: 'PRs (2) · blocked' }).click();
    const entries = await profile.locator('#prs p').allTextContents();
    assert.equal(entries.length, 2);
    for (const [i, entry] of entries.entries()) {
      assert.ok(entry.includes(`synthetic/sample#${heads[i].number}`) && entry.includes(heads[i].head));
      assert.ok(entry.includes(`Author ${101 + i}`) && entry.includes(`Attempts ${1 - i}/3`));
      assert.match(entry, i ? /Second delivery.*CI failed.*Review changes.*out-of-scope/s :
        /First delivery.*merged.*CI passed.*Review approved.*confirmed/s);
    }
    assert.equal(await profile.locator('#prs button, #prs a:not([href^="/?pr="])').count(), 0);
    assert.equal(await profile.locator('#prs a[target="_blank"]').count(), 2);
  }
  console.log('Two profiles: pending, exact merged head and blocked PR confirmed against PostgreSQL: pass');
  stage = 'sign-out during approval and denied saved-author merge';
  await page.locator('.new').click();
  await deliver(page, 'Denied delivery');
  await page.locator('#prs summary').filter({ hasText: 'pending' }).waitFor();
  const sibling = await context.newPage();
  await sibling.goto(page.url());
  await sibling.locator('#prs summary').waitFor();
  await sibling.evaluate(() => {
    const json = Response.prototype.json;
    Response.prototype.json = async function () {
      const data = await json.call(this);
      if (this.url.endsWith('?markdown') && !window.releaseHistory)
        await new Promise(resolve => { window.releaseHistory = resolve; });
      return data;
    };
  });
  await sibling.waitForFunction(() => !!window.releaseHistory);
  await peer.goto(page.url());
  await peer.locator('nav .mark.pending').waitFor();
  await page.locator('#profile summary').click();
  await page.locator('#logout').click();
  stage = 'sibling clears all protected views';
  await sibling.locator('#account').waitFor();
  await sibling.evaluate(() => window.releaseHistory());
  assert.equal(await sibling.locator('nav a, #sessions *, article, #prs *').count(), 0);
  assert.equal(await sibling.evaluate(async () => (await fetch('/runs')).status), 401);
  await sibling.close();
  stage = 'independent claim and approval';
  await peer.locator('#claim').click();
  await peer.locator('#holder').filter({ hasText: '102' }).waitFor();
  assert.equal(await command('deny-merge'), 'ready');
  assert.equal(await command('approve'), 'verified');
  await peer.locator('article .error').filter({ hasText: 'Repository denied' }).waitFor();
  await peer.reload();
  stage = 'reconnected denied PR and PostgreSQL';
  await peer.locator('#prs summary').filter({ hasText: 'blocked' }).click();
  assert.match(await peer.locator('#prs p').textContent(), /Author 101.*Repository denied.*Restore/s);
  assert.equal(await peer.locator('article button').count(), 0);
  assert.equal(await command('denied'), 'verified');
  console.log('Sibling sign-out, independent claim, grant loss, controls and refused merge confirmed: pass');
}

async function deployed() {
  const restore = process.argv.includes('--restored');
  const access = await deploy();
  async function pair(credentials, run) {
    await withEdge(async (context, page) => {
      await protect(context, page, credentials.token);
      await login(page, 1);
      await withEdge(async (other, peer) => {
        await protect(other, peer, credentials.token);
        assert.equal(await peer.evaluate(async () => (await fetch('/runs')).status), 401);
        await login(peer, 2);
        await run(page, peer);
      }, credentials.pin);
    }, credentials.pin);
  }
  let first, queued, delivery, head, files, noteRun, waiting, follower, stopped;
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const proof = run => manage('proof', run.sessionId);
  const title = `/ask Decision ${randomUUID()}?`;
  try {
    stage = 'wrong pin and competing worker';
    await assert.rejects(probe({ ...access, pin: 'A'.repeat(43) + '=' }), /Wrong pin/);
    manage('contend');
    await pair(access, async (page, peer) => {
      if (process.argv.includes('--force-failure')) {
        stage = 'forced cleanup';
        throw Error();
      }
      stage = 'deployed handoff';
      first = await submit(page, title);
      await page.getByLabel('Your answer').waitFor();
      await peer.locator('nav a').filter({ hasText: title }).click();
      await peer.locator('#claim').click();
      queued = await submit(peer, 'queued decision');
      await page.getByText('Queue · 1', { exact: true }).waitFor();
      assert.equal(await peer.locator('article button, article input').count(), 0);
      assert.deepEqual(proof(first).map(r => [r.request_id,r.author,r.status]),
        [[first.requestId,'101','waiting'],[queued.requestId,'102','queued']]);
      await button(page, 'Stop').click();
      assert.match(await answer(peer, 2), /102: queued decision/);
      assert.deepEqual(proof(first).map(r => r.status), ['stopped','finished']);
      await button(page, 'Resume').click();
      await page.getByLabel('Your answer').waitFor();
      stage = 'deployed author-only denial';
      manage('fixture', 'deny', '101', 'copilot');
      await page.getByLabel('Your answer').fill('blue');
      await button(page, 'Answer').click();
      await peer.locator('article .error').filter({ hasText: 'Copilot denied' }).waitFor();
      const [blocked] = proof(first);
      assert.equal(blocked.answer, 'blue');
      assert.equal(blocked.status, 'blocked');
      assert.match(blocked.error, /Copilot denied/);
      stage = 'independent Session while blocked';
      await peer.locator('.new').click();
      await submit(peer, 'independent');
      assert.match(await answer(peer, 1), /102: independent/);
      stage = 'restored author after denial';
      manage('fixture', 'restore', '101', 'copilot');
      await button(page, 'Stop').click();
      await button(page, 'Resume').click();
      assert.equal(await answer(page, 1), '101: blue');
      console.log('PostgreSQL: FIFO, Stop, answer, denied author, independent client and Resume passed');

      stage = 'deployed redaction and attributed tools';
      await page.locator('.new').click();
      const withheld = await page.evaluate(async () => {
        const response = await fetch('/runs', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: crypto.randomUUID(), text: 'withhold\ud800' }) });
        return [response.status, await response.json()];
      });
      assert.deepEqual(withheld, [422, 'Content withheld']);
      const task = async (operation, args) => {
        const text = `/${operation} ${JSON.stringify(args)}`;
        const run = await submit(page, text, `/${operation}`);
        await answer(page, await page.locator('article').count());
        return [run, JSON.parse(await page.locator('article').last().locator('.reply code').textContent()).items];
      };
      const [note, [record]] = await task('note.append', { text: 'blue decision' });
      noteRun = note;
      assert.equal(record.author, '101');
      const [memory, [entry]] = await task('memory.create', { text: 'blue decision' });
      assert.equal(entry.runId, memory.requestId);
      assert.equal((await task('memory.search', { author: '101' }))[1][0].id, entry.id);
      assert.equal((await task('memory.read', { id: entry.id }))[1][0].sessionId, note.sessionId);
      const [saved, created] = proof(note);
      assert.deepEqual([saved.request_id, saved.notes, created.request_id, created.memory],
        [note.requestId, 1, memory.requestId, 1]);
      await page.locator('.new').click();
      const update = { id: entry.id, version: entry.version, text: 'navy decision' };
      assert.equal((await task('memory.update', update))[1][0].version, 2);
      assert.equal((await task('memory.search', { text: 'navy' }))[1][0].id, entry.id);
      await page.locator('.new').click();
      assert.ok((await task('sessions.search', { text: title }))[1].some(r => r.id === first.sessionId));
      assert.ok((await task('sessions.search', { status: 'finished' }))[1].some(r => r.id === first.sessionId));
      assert.ok((await task('passages.search', { text: 'blue' }))[1].some(r => r.kind === 'note'));
      await page.locator('.new').click();
      assert.ok((await task('sessions.read', { id: first.sessionId }))[1].some(r => r.text === 'blue'));
      console.log('Earlier decision, idempotent note, attributed memory, filtered reads and withholding passed');

      stage = 'deployed files and shared navigation';
      await page.locator('.new').click();
      files = await submit(page, '/files <script>document.title="bad"</script> **Blue**', '/files');
      await answer(page, 1);
      await peer.goto(page.url());
      stage = 'shared Markdown';
      await peer.locator('.prompt strong').waitFor();
      assert.equal(await peer.evaluate(async () =>
        (await fetch(`/sessions/${location.hash.slice(1)}/files/..%2F..%2Fsecrets`)).status), 404);
      await peer.locator('#files').click();
      for (const name of ['report.md','page.html']) {
        stage = `opening ${name}`;
        const [file] = await Promise.all([
          peer.context().waitForEvent('page', { timeout: 10000 }),
          peer.locator('#tree').getByText(name).click()
        ]);
        stage = `previewing ${name}`;
        if (name === 'report.md') await file.locator('section h1').filter({ hasText: 'Report 101' }).waitFor();
        else {
          const frame = file.frameLocator('iframe');
          await frame.locator('h2').waitFor();
          assert.equal(await frame.locator('script').count(), 0);
          assert.match(await frame.locator('meta').getAttribute('content'), /default-src 'none'/);
        }
        await file.close();
      }
      stage = 'participant link in new tab';
      if (restore) {
        await submit(page, '/files second', '/files second');
        await answer(page, 2);
        await peer.locator('#tree').getByText('report-2.md').waitFor();
        await page.locator('.new').click();
        stopped = await submit(page, '/ask Stopped?');
        await page.getByLabel('Your answer').waitFor();
        await button(page, 'Stop').click();
        await button(page, 'Resume').waitFor();
        await page.locator('.new').click();
        waiting = await submit(page, '/ask Waiting?');
        await page.getByLabel('Your answer').waitFor();
        await peer.goto(page.url());
        await peer.locator('#claim').click();
        follower = await submit(peer, 'after recovery');
        await page.getByText('Queue · 1', { exact: true }).waitFor();
      }
      await page.locator('#participant').selectOption('me');
      assert.equal(new URL(page.url()).searchParams.get('participant'), 'me');
      assert.equal(await page.locator('nav a').filter({ hasText: 'independent' }).count(), 0);
      const [sibling] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 10000 }),
        page.locator(`nav a[href="#${first.sessionId}"]`).click({ button: 'middle' })
      ]);
      stage = 'new tab conversation';
      await sibling.waitForLoadState();
      assert.equal(new URL(sibling.url()).hash, '#' + first.sessionId);
      assert.equal(new URL(sibling.url()).searchParams.get('participant'), 'me');
      await sibling.locator('#identity').waitFor();
      await sibling.locator('.answer').waitFor();
      stage = 'new tab theme';
      await page.locator('#profile summary').click();
      await page.locator('#theme').selectOption('dark');
      await sibling.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      await sibling.close();
      stage = 'deployed delivery and disconnect';
      await page.locator('.new').click();
      await page.locator('#repository').selectOption('sample');
      await page.locator('#delivery').check();
      delivery = await submit(page, `Deliver ${randomUUID()}`);
      await peer.goto(page.url());
      await page.close();
      await peer.locator('#claim').click();
      await peer.locator('#prs summary').click();
      const pr = peer.locator('#prs p');
      await pr.filter({ hasText: 'Waiting for checks' }).waitFor();
      head = /Head ([a-f0-9]{64})/.exec(await pr.innerText())[1];
      review(delivery.requestId, 'repair', head);
      await pr.filter({ hasText: 'Attempts 1/3' }).filter({ hasText: 'Waiting for checks' }).waitFor();
      const repaired = /Head ([a-f0-9]{64})/.exec(await pr.innerText())[1];
      assert.notEqual(repaired, head);
      assert.throws(() => review(delivery.requestId, 'approve', head));
      head = repaired;
      review(delivery.requestId, 'pending', head);
      await pr.filter({ hasText: 'Waiting for approval' }).waitFor();
      assert.equal(proof(delivery)[0].state.evidence.review, 'pending');
      if (!restore) manage('fixture', 'deny', '102', 'copilot');
    });
    stage = 'fresh deployed attach after restart';
    if (restore) {
      stage = 'protected backup and post-checkpoint approval';
      manage('backup');
      await restart();
      manage('fixture', 'deny', '102', 'copilot');
      review(delivery.requestId, 'approve', head);
      for (let i = 0; i < 15 && proof(delivery)[0].status !== 'finished'; i++)
        await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(proof(delivery)[0].state.merged, head);
      stage = 'restore independent deployment';
      manage('restore');
    }
    const recovered = await restart();
    if (restore) {
      stage = 'restored pending PR recognizes independent merge';
      assert.equal(proof(delivery)[0].status, 'finished');
    }
    await pair(recovered, async (page, peer) => {
      for (const profile of [page, peer]) {
        await profile.goto(`${url}/#${delivery.sessionId}`);
        await profile.locator('#prs summary').click();
        if (!restore) await profile.locator('#prs p').filter({ hasText: 'Waiting for approval' }).waitFor();
        else await profile.locator('#prs p').filter({ hasText: 'Attempts 1/3' }).waitFor();
      }
      assert.equal(await peer.locator('article button').count(), 0);
      if (!restore) review(delivery.requestId, 'approve', head);
      for (const profile of [page, peer]) await profile.locator('#prs summary').filter({ hasText: 'merged' }).waitFor();
      const [row] = proof(delivery);
      assert.deepEqual([row.request_id,row.author,row.status,row.state.merged,row.target.digest],
        [delivery.requestId,'101','finished',head,head]);
      assert.deepEqual([row.target.build,row.target.test,row.target.delivery.verified],
        ['passed','passed',row.target.revision]);
      assert.deepEqual(row.effects.sort(), ['merge','push']);
      await peer.locator('.new').click();
      const denied = await submit(peer, 'Check retained denial');
      await peer.locator('.error').filter({ hasText: 'Copilot denied' }).waitFor();
      assert.equal(proof(denied)[0].status, 'blocked');
      manage('fixture', 'restore', '102', 'copilot');
      if (!restore) {
        stage = 'simulated link and selected PR';
        const menu = page.locator('#prs');
        assert.equal(await menu.locator('a').count(), 1);
        await peer.goto(page.url());
        await page.locator('#claim').click();
        await page.locator('#holder').filter({ hasText: 'Holder 101' }).waitFor();
        const deliver = async (profile, text) => {
          await profile.locator('#repository').selectOption('sample');
          await profile.locator('#delivery').check();
          return submit(profile,text);
        };
        stage = 'two system tabs and logout during delivery';
        const tab = await page.context().newPage();
        await tab.goto(page.url());
        await tab.locator('#identity').waitFor();
        for (const colorScheme of ['light','dark']) {
          for (const current of [page,tab]) {
            await current.emulateMedia({ colorScheme });
            await current.waitForFunction(scheme => document.documentElement.dataset.theme === 'system' &&
              getComputedStyle(document.documentElement).colorScheme === scheme, colorScheme);
          }
        }
        await page.locator('#profile summary').click();
        const second = await deliver(page,'Continue on logout');
        await page.locator('#logout').click();
        for (const current of [page,tab]) await current.locator('#account').waitFor();
        await tab.close();
        const prs = peer.locator('#prs');
        if (!await prs.evaluate(node => node.open)) await prs.locator('summary').click();
        await prs.locator('p').filter({ hasText: 'Waiting for checks' }).waitFor();
        const secondHead = proof(second)[1].state.head;
        review(second.requestId,'approve',secondHead);
        await prs.locator('summary').filter({ hasText: 'PRs (2) · merged' }).waitFor();
        assert.equal(proof(second)[1].state.merged,secondHead);
        stage = 'third repair pending versus fourth blocked';
        await peer.locator('#claim').click();
        const third = await deliver(peer,'Repair budget');
        const entry = prs.locator('p').filter({ hasText: 'Repair budget' });
        let current;
        for (let attempt = 0; attempt <= 3; attempt++) {
          await entry.filter({ hasText: `Attempts ${attempt}/3` }).filter({ hasText: 'Waiting for checks' }).waitFor();
          current = /Head ([a-f0-9]{64})/.exec(await entry.innerText())[1];
          review(third.requestId,attempt === 3 ? 'pending' : 'repair',current);
        }
        await entry.filter({ hasText: 'Waiting for approval' }).waitFor();
        const pending = proof(third)[2];
        assert.deepEqual([pending.status,pending.target.delivery.attempts,pending.state.evidence.review],
          ['waiting',3,'pending']);
        review(third.requestId,'repair',current);
        await entry.filter({ hasText: 'Review remaining findings manually' }).waitFor();
        await prs.locator('summary').filter({ hasText: 'PRs (3) · blocked' }).waitFor();
        const records = proof(third);
        assert.deepEqual(records.map(r => [r.author,r.status]),[['101','finished'],['101','finished'],['102','blocked']]);
        assert.equal(records[2].state.evidence.ci,'failed');
        assert.equal(records[2].target.delivery.attempts,3);
        assert.ok(!records[2].state.merged);
        assert.equal(await prs.locator('summary .dot').evaluate(dot => getComputedStyle(dot).backgroundColor),
          'rgb(144, 43, 52)');
        stage = 'three protected simulated PR tabs';
        assert.equal(await prs.locator('a').count(),3);
        for (const [i,record] of records.entries()) {
          const [detail] = await Promise.all([peer.context().waitForEvent('page',{ timeout:10000 }),
            prs.locator('a').nth(i).click()]);
          await detail.locator('#prs p[aria-current]:visible').filter({ hasText: record.request_id }).waitFor();
          assert.equal(new URL(detail.url()).origin,url);
          assert.equal(new URL(detail.url()).searchParams.get('pr'),String(record.state.number));
          assert.equal(await detail.evaluate(() => window.opener === null),true);
          await detail.close();
        }
        console.log('System tabs and logout: original author merged. Three local PR tabs; repair 3 pending, fourth blocked on failed CI; manual review required.');
      }
      if (restore) {
        stage = 'restored names and attributed notes';
        for (const profile of [page, peer]) {
          await profile.goto(`${url}/#${files.sessionId}`);
          await profile.locator('#files').click();
          const [tab] = await Promise.all([profile.context().waitForEvent('page', { timeout: 10000 }),
            profile.locator('#tree').getByText('report-2.md').click()]);
          await tab.locator('section').filter({ hasText: 'second' }).waitFor();
          await tab.close();
          await profile.goto(`${url}/#${noteRun.sessionId}`);
          await profile.locator('.note').filter({ hasText: 'blue decision' }).waitFor();
          await profile.goto(`${url}/#${waiting.sessionId}`);
          await profile.getByText('Queue · 1', { exact: true }).waitFor();
        }
        stage = 'restored queue, answer and stopped run';
        assert.equal(proof(noteRun)[0].notes, 1);
        assert.equal(await peer.locator('article button, article input').count(), 0);
        await page.getByLabel('Your answer').fill('recovered');
        await button(page, 'Answer').click();
        assert.match(await answer(peer, 2), /102: after recovery/);
        assert.deepEqual(proof(waiting).map(r => [r.request_id,r.author,r.status,r.answer]),
          [[waiting.requestId,'101','finished','recovered'],[follower.requestId,'102','finished',null]]);
        await page.goto(`${url}/#${stopped.sessionId}`);
        await button(page, 'Resume').waitFor();
        assert.equal(proof(stopped)[0].status, 'stopped');
        await button(page, 'Resume').click();
        await page.getByLabel('Your answer').waitFor();
        assert.equal(proof(stopped)[0].status, 'waiting');
        console.log('Restored duplicate file names, note, FIFO, answer, Stop/Resume and current merge passed');
      }
      console.log('Fresh profiles: retained edit, isolated retest, pending review, author and tested-head merge passed');
    });
  } finally { teardown(); }
}

try {
  if (process.argv.includes('--deployed') || process.argv.includes('--restored')) await deployed();
  else await remote(live ? 'live' : 'edge', async ({ send, receive }) => {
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
    error.message.includes('strict mode violation') ? 'ambiguous locator' :
    error.message.includes('closed') ? 'closed' :
    error.message.includes('not defined') ? 'undefined name' : 'failed';
  const line = error.stack?.match(/browser\.js:(\d+):/)?.[1];
  console.error(`${stage}: ${reason}${line ? ` (browser.js:${line})` : ''}`);
  process.exitCode = 1;
}
