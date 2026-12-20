import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { listen } from '../src/web/index.js';
import { temporary, request } from './helpers.js';
import { fixtureStart } from '../src/agent/fixture/index.js';
import { ServiceError } from '../src/store/common.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const input = (requestId = 'r', title = 'Report', type = 'markdown', content = 'safe') => ({ requestId, title, type, content });
function controlled() {
  const calls = [];
  return { calls, select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start(task, cb, actor, tools) { calls.push({ task, cb, actor, tools }); return { cancel() {} }; } };
}
const handler = (call, name) => call.tools.find(tool => tool.name === name).handler;
async function server(t, sessions, identity) {
  const srv = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => srv.close());
  return `http://127.0.0.1:${srv.address().port}`;
}
async function get(origin, path, actor) {
  const response = await fetch(`${origin}${path}`, { headers: actor ? { cookie: `c5_session=${actor}` } : {} });
  const body = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
  return { status: response.status, body };
}

test('T-14 protected ordinary artifact routes, metadata, association and safe failures', async t => {
  const store = new Store(await temporary(t));
  const adapter = controlled();
  const sessions = new Sessions(store, adapter);
  const origin = await server(t, sessions);
  const id = (await sessions.create()).id;
  const foreign = (await sessions.create()).id;
  await sessions.submit(id, 'ordinary');
  const artifact = await handler(adapter.calls[0], 'artifact_create')(input('r', 'Report', 'json', '{"safe":"yes"}'));
  assert.equal((await get(origin, `/sessions/${id}/artifacts`)).status, 200);
  assert.equal((await get(origin, `/sessions/${id}/artifacts/${artifact.id}`)).status, 200);
  assert.equal((await get(origin, `/sessions/${foreign}/artifacts/${artifact.id}`)).status, 404);
  assert.equal((await get(origin, `/sessions/${id}/artifacts/missing`)).status, 404);
  const list = await get(origin, `/api/sessions/${id}/artifacts`);
  assert.equal(list.status, 200); assert.equal(list.body.artifacts[0].id, artifact.id); assert.equal(list.body.artifacts[0].content, undefined);
  assert.deepEqual((await get(origin, `/api/sessions/${id}/artifacts/${artifact.id}`)).body, artifact);
  assert.equal((await get(origin, `/api/sessions/${foreign}/artifacts/${artifact.id}`)).status, 404);
  for (const query of ['limit=0', 'limit=101', 'offset=-1', 'limit=1.5', 'limit=', 'limit=1&limit=2']) assert.equal((await get(origin, `/api/sessions/${id}/artifacts?${query}`)).status, 400);
  assert.equal((await get(origin, `/api/sessions/${id}/artifacts?limit=1&offset=1`)).body.artifacts.length, 0);
  assert.equal((await get(origin, `/api/sessions/${id}/artifacts/bad%20id`)).status, 400);
  assert.equal((await request(origin, `/api/sessions/${id}/artifacts`, 'POST', input())).status, 404);
  sessions.redactor = async () => { throw new Error('private redactor failure'); };
  const failure = await get(origin, `/api/sessions/${id}/artifacts/${artifact.id}`);
  assert.equal(failure.status, 503); assert.equal(failure.body.error, 'Content redaction unavailable.');
});

test('T-14 shared artifact routes check admission and revocation before association', async t => {
  const store = new Store(await temporary(t));
  const adapter = controlled();
  let admitted = true;
  const roster = [alice, bob];
  const identity = { async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value === 'outsider' || value === 'bob' && !admitted) throw new ServiceError(403, 'Not admitted.'); return roster.find(item => item.id === value); }, async admitted(id) { return id === 'alice' || id === 'bob' && admitted; } };
  const sessions = new Sessions(store, adapter, { shared: true, identity });
  const origin = await server(t, sessions, identity);
  const id = (await sessions.create(alice)).id;
  await sessions.submit(id, 'shared', 'r', alice);
  const artifact = await handler(adapter.calls[0], 'artifact_create')(input());
  for (const path of [`/sessions/${id}/artifacts`, `/sessions/${id}/artifacts/${artifact.id}`]) {
    const anonymous = await get(origin, path);
    assert.equal(anonymous.status, 401); assert.match(anonymous.body, /Sign in/);
    const denied = await get(origin, path, 'outsider');
    assert.equal(denied.status, 403); assert.match(denied.body, /not admitted/i);
  }
  assert.equal((await get(origin, `/api/sessions/${id}/artifacts`)).status, 401);
  assert.equal((await get(origin, `/api/sessions/${id}/artifacts/${artifact.id}`, 'outsider')).status, 403);
  assert.equal((await get(origin, `/api/sessions/${id}/artifacts/${artifact.id}`, 'bob')).body.actor.id, 'alice');
  admitted = false;
  assert.equal((await get(origin, `/api/sessions/${id}/artifacts/${artifact.id}`, 'bob')).status, 403);
  assert.equal((await get(origin, `/sessions/${id}/artifacts/${artifact.id}`, 'bob')).status, 403);
});

test('T-14 inert Markdown/JSON renderer and no unsafe HTML sink', async () => {
  const { artifactUrl, renderArtifact } = await import('../web/assets/artifacts.js');
  for (const url of ['https://example.test/a', 'http://example.test', 'mailto:alice@example.test']) assert.equal(artifactUrl(url), url);
  for (const url of ['javascript:alert(1)', 'java\nscript:alert(1)', 'jav&#x61;script:alert(1)', 'data:text/html,x', '//example.test', '/relative', '../relative', '#fragment', 'https:\\\\evil.test']) assert.equal(artifactUrl(url), null);
  const document = { createTextNode(text) { return text; }, createElement(tag) { return { tag, children: [], attrs: {}, setAttribute(key, value) { this.attrs[key] = value; }, append(...items) { this.children.push(...items); }, get textContent() { return (this.text || '') + this.children.map(item => typeof item === 'string' ? item : item.textContent).join(''); }, set textContent(value) { this.text = value; } }; } };
  const markdown = '# Heading\n\n[ok](https://example.test) [bad](javascript:alert(1)) ![image](https://example.test/x)\n\n<script>alert(1)</script> <img src=x onerror=alert(1)> <iframe src=x></iframe> <form action=x></form>\n<a href="[hidden](https://evil.test)">raw</a>';
  const rendered = renderArtifact(document, { type: 'markdown', content: markdown });
  const all = node => [node, ...node.children.flatMap(item => typeof item === 'string' ? [] : all(item))];
  const nodes = all(rendered);
  assert.deepEqual(nodes.filter(item => item.tag === 'a').map(item => item.attrs.href), ['https://example.test']);
  assert.equal(nodes.some(item => ['script', 'img', 'iframe', 'form'].includes(item.tag)), false);
  assert.match(rendered.textContent, /<script>alert\(1\)<\/script>/);
  assert.match(rendered.textContent, /javascript:alert\(1\)/);
  const json = renderArtifact(document, { type: 'json', content: '{"html":"<img src=x>","safe":true}' });
  assert.equal(json.tag, 'pre'); assert.equal(json.textContent, '{"html":"<img src=x>","safe":true}');
  assert.doesNotMatch(await readFile('web/app.js', 'utf8'), /innerHTML/);
  assert.doesNotMatch(await readFile('web/assets/artifacts.js', 'utf8'), /innerHTML/);
});

test('T-14 standalone Resume reuses the same run and Fixture pauses only before first completion', async t => {
  const adapter = controlled();
  const sessions = new Sessions(new Store(await temporary(t)), adapter);
  const id = (await sessions.create()).id;
  const run = await sessions.submit(id, 'ordinary');
  await sessions.stop(id, run.id);
  const resumed = await sessions.resume(id, run.id);
  assert.equal(resumed.id, run.id); assert.equal(resumed.generation, 1);
  assert.equal(adapter.calls.length, 2);
  assert.equal((await sessions.resume(id, run.id)).id, run.id);
  const events = [];
  const tools = [{ name: 'artifact_create', handler: async () => ({ id: 'artifact' }) }];
  tools.generation = 0;
  const task = 'fixture:pause [{"name":"artifact_create","args":{}}]';
  const first = fixtureStart(task, event => events.push(event), 60, '', tools);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(events.some(event => event.type === 'result'), false);
  assert.equal(events.some(event => event.type === 'progress' && /paused/i.test(event.text)), true);
  first.cancel();
  tools.generation = 1;
  const next = fixtureStart(task, event => events.push(event), 60, '', tools);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(events.some(event => event.type === 'result'), true);
  next.cancel();
});
