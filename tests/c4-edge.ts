import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createConversation } from '../src/conversation/index.ts';
import { BrowserSetupFailure, interruption, Interrupted, withBrowser } from './c4-browser-fixture.ts';

const first = Promise.withResolvers<string>();
const hostilePrompt = '<img src=x onerror="window.c4Ran=true">';
const hostileReply = '<script>window.c4Ran=true</script>';
const recorded: string[] = [];
let opened = 0;
let retired = 0;
const chat = createConversation({ async open() {
  const id = ++opened;
  return {
    async send(prompt) {
      recorded.push(prompt);
      if (recorded.length === 1) return first.promise;
      if (prompt === 'fail') throw new Error('PRIVATE internal failure');
      return id === 1 ? 'contextual follow-up' : 'fresh context';
    },
    async retire() { retired++; },
  };
} });

const run = interruption();
let stage = 'startup';
try {
  await withBrowser(run.signal, async ({ origin, context, version }) => {
    stage = 'send and pending state';
    const page = context.pages()[0];
    const posts: string[] = [];
    context.on('request', request => {
      if (request.method() === 'POST') posts.push(request.url());
    });
    await page.goto(origin);
    await page.getByText('Ready', { exact: true }).waitFor();
    await page.getByLabel('Message').fill(hostilePrompt);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText('Waiting for a full reply…').waitFor();
    const second = await context.newPage();
    await second.goto(origin);
    await second.getByText(hostilePrompt, { exact: true }).waitFor();
    await second.getByText('Waiting for a full reply…').waitFor();
    assert.equal(await second.getByRole('button', { name: 'Send' }).isDisabled(), true);
    await page.reload();
    await page.getByText(hostilePrompt, { exact: true }).waitFor();
    await page.getByText('Waiting for a full reply…').waitFor();
    first.resolve(hostileReply);
    for (const tab of [page, second]) {
      await tab.getByText(hostileReply, { exact: true }).waitFor();
      assert.equal(await tab.locator('#messages img,#messages script').count(), 0);
      assert.equal(await tab.evaluate(() => Object.hasOwn(window, 'c4Ran')), false);
    }
    assert.equal(posts.length, 1);

    stage = 'follow-up and recovery';
    const send = async (text: string, result: string) => {
      await page.getByLabel('Message').fill(text);
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText(result).waitFor();
    };
    await send('follow up', 'contextual follow-up');
    await send('fail', 'The model context was lost.');
    assert.doesNotMatch(await page.locator('main').innerText(), /PRIVATE/);
    assert.equal(retired, 1);
    await send('recover', 'fresh context');
    assert.equal(opened, 2);
    assert.deepEqual(recorded, [hostilePrompt, 'follow up', 'fail', 'recover']);

    stage = 'framing refusal';
    const framing = await context.newPage();
    const refused = framing.waitForEvent('requestfailed', { predicate: request => request.url() === `${origin}/`, timeout: 5_000 });
    await framing.evaluate(url => {
      const frame = document.createElement('iframe');
      frame.src = url;
      document.body.append(frame);
    }, `${origin}/`);
    await refused;
    assert.equal(framing.frames().some(frame => frame !== framing.mainFrame() && frame.url() === `${origin}/`), false);

    stage = 'concurrent interruption cleanup';
    const cancel = new AbortController();
    let nestedRoot: string | undefined;
    await assert.rejects(withBrowser(AbortSignal.any([run.signal, cancel.signal]), async nested => {
      nestedRoot = nested.root;
      assert.notEqual(nested.origin, origin);
      await nested.context.pages()[0].goto(nested.origin);
      cancel.abort(new Interrupted());
    }, createConversation({ async open() { throw new Error('not used'); } })), Interrupted);
    assert.ok(nestedRoot);
    await assert.rejects(access(nestedRoot), { code: 'ENOENT' });
    assert.equal((await fetch(`${origin}/api/conversation`)).status, 200);
    await page.getByText('fresh context', { exact: true }).waitFor();
    console.log(`Node ${process.versions.node} / headless Edge ${version}: synthetic fixture, framing refusal and interrupted concurrent cleanup passed.`);
  }, chat);
} catch (error) {
  const category = error instanceof assert.AssertionError ? 'behavior assertion' :
    error instanceof BrowserSetupFailure ? error.message :
    error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'fixture unavailable';
  console.error(`Edge verification failed at ${stage} (${category}).`);
  process.exitCode = 1;
} finally {
  run.dispose();
}
