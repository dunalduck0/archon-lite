import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { createConversation } from '../src/conversation/index.ts';
import { listenConversation } from '../src/server/http.ts';

test('real HTTP protects the browser boundary before admission and preserves ordered snapshots', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<string>();
  const prompts: string[] = [];
  const chat = createConversation({ async open() {
    return {
      async send(prompt) {
        prompts.push(prompt);
        entered.resolve();
        return release.promise;
      },
      async retire() {},
    };
  } });
  const fixture = await listenConversation(chat);
  const origin = fixture.origin;
  const api = `${origin}/api/conversation`;
  const submit = (body: string, headers: Record<string, string> = {}) => fetch(`${origin}/api/turn`, {
    method: 'POST', body, headers: { 'content-type': 'application/json', ...headers },
  });
  try {
    const initial = await fetch(api);
    assert.equal(initial.headers.get('x-frame-options'), 'DENY');
    assert.match(initial.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.deepEqual(await initial.json(), { messages: [], pending: false, error: null });
    assert.doesNotMatch(await (await fetch(origin)).text(), /session-search|Search retained Sessions|pending-requests|Check request status/);
    for (const [action, method] of [['oauth-claim', 'POST'], ['oauth-holder', 'GET'],
      ['pending-requests', 'GET'], ['pending-requests', 'POST'], ['pending-requests/reconcile', 'POST'],
      ['pending-requests/stop', 'POST'], ['pending-requests/resume', 'POST'], ['pending-requests/status', 'POST']]) {
      assert.equal((await fetch(`${origin}/api/sessions/${'z'.repeat(24)}/${action}`, {
        method, headers: { origin },
      })).status, 404);
    }
    for (const init of [{}, { method: 'POST', headers: { origin, 'content-type': 'text/plain; charset=utf-8' },
      body: 'synthetic search' }]) {
      assert.equal((await fetch(`${origin}/api/sessions/search`, init)).status, 404);
    }
    const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
      request(api, { headers: { host: 'localhost:4401' } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject).end();
    });
    assert.equal(wrongHost, 403);
    for (const bad of ['null', 'https:' + origin.slice(5), origin.replace(/:\d+$/, ':4499'), 'http://localhost:4401']) {
      if (bad !== origin) assert.equal((await fetch(api, { headers: { origin: bad } })).status, 403);
    }
    assert.equal((await submit('{"prompt":"missing Origin"}')).status, 403);
    assert.equal((await submit('{"prompt":"wrong Origin"}', { origin: 'https://example.invalid' })).status, 403);
    assert.equal((await submit('{"prompt":"wrong content"}', { origin, 'content-type': 'text/plain' })).status, 415);
    for (const body of ['{', '{"prompt":"   "}', '{"prompt":3}', '{"prompt":"a","extra":true}', 'null']) {
      assert.equal((await submit(body, { origin })).status, 400);
    }
    assert.deepEqual(prompts, []);
    const pending = submit('{"prompt":"ordered"}', { origin });
    await entered.promise;
    const expected = { messages: [{ role: 'user', text: 'ordered' }], pending: true, error: null };
    assert.deepEqual(await (await fetch(api)).json(), expected);
    const busy = await submit('{"prompt":"stale"}', { origin });
    assert.equal(busy.status, 409);
    assert.deepEqual(await busy.json(), { ...expected, error: { code: 'busy', contextLost: false } });
    assert.deepEqual(await (await fetch(api)).json(), expected);
    release.resolve('full reply');
    const settled = { ...expected, pending: false, messages: [...expected.messages, { role: 'assistant', text: 'full reply' }] };
    assert.deepEqual(await (await pending).json(), settled);
    assert.deepEqual(await (await fetch(api)).json(), settled);
    assert.deepEqual(prompts, ['ordered']);
  } finally {
    release.resolve('');
    await fixture.close();
  }
});
