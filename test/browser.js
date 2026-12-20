import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { remote } from './remote.js';
import { withEdge } from './profile.js';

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
  assert.equal((await response).status(), 202);
  await page.locator('article .prompt').filter({ hasText: displayed }).last().waitFor();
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
  await context.addInitScript(() => {
    requestAnimationFrame(function beforePaint() {
      if (!document.body) return requestAnimationFrame(beforePaint);
      window.firstTheme = document.documentElement.dataset.theme;
    });
  });
  await context.route('**/*', route => {
    const request = route.request();
    if (watching && request.method() !== 'GET') writes++;
    if (new URL(request.url()).origin !== url) {
      attempts.push([request.url(), Object.hasOwn(request.headers(), 'x-c2-key')]);
      return route.abort();
    }
    return route.continue({ headers: { ...request.headers(), 'x-c2-key': key } });
  });
  await open(page);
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
    await page.locator('#toggle').click();
    assert.equal(await page.locator('nav').isVisible(), false);
    await page.locator('#toggle').click();
    await page.locator('nav a').first().click();
    await page.locator('#claim').click({ trial: true });
  }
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
  assert.equal(await peer.locator('article, nav a, #tree *').count(), 0);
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
    assert.equal(await profile.locator('#prs a, #prs button').count(), 0);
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
  assert.equal(await sibling.locator('nav a, article, #prs *').count(), 0);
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
    error.message.includes('strict mode violation') ? 'ambiguous locator' :
    error.message.includes('closed') ? 'closed' :
    error.message.includes('not defined') ? 'undefined name' : 'failed';
  console.error(`${stage}: ${reason}`);
  process.exitCode = 1;
}
