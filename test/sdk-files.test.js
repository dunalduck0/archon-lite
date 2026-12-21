import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Artifacts } from '../src/artifacts/index.js';
import { Store } from '../src/store/index.js';
import { PostgresStore } from '../src/store/postgres/index.js';
import { ServiceError } from '../src/store/common.js';
import { Sessions } from '../src/sessions/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const controlled = () => ({ select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } });
const scope = (sessionId, runId, actor = alice, generation = 0) => ({ sessionId, runId, actor, generation, shared: true, active: () => true, checkAdmission: async () => {} });
const status = value => error => error.status === value;
async function fixture(t) {
  const directory = await temporary(t);
  const base = join(directory, 'sdk');
  const store = new Store(directory);
  const sessions = new Sessions(store, controlled(), { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(alice)).id;
  const run = await sessions.submit(id, 'Alice', 'a', alice);
  const artifacts = new Artifacts(store, undefined, { baseDirectory: base });
  return { directory, base, store, sessions, id, run, artifacts };
}
async function output(base, actor, sdk, path, content = 'safe') {
  const { sdkHome } = await import('../src/artifacts/index.js');
  const target = join(sdkHome(base, actor), 'session-state', sdk, 'files', path);
  await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, content); return target;
}

test('M-52 scoped SDK file output is authored in the registered home and rejects traversal and links', async t => {
  const { base, store, id, run, artifacts } = await fixture(t);
  const current = scope(id, run.id);
  await assert.rejects(artifacts.writeFile({ path: 'safe.md', content: 'safe' }, current), status(503));
  await artifacts.registerSDK(current, 'sdk-a');
  const result = await artifacts.writeFile({ path: 'reports/live.md', content: '# live\n' }, current);
  assert.equal(result.path, 'reports/live.md'); assert.equal(result.actor.id, 'alice');
  assert.equal((await artifacts.openFile(current, result.id)).content, '# live\n');
  assert.equal((await artifacts.writeFile({ path: 'reports/live.md', content: '# updated\n' }, current)).id, result.id);
  await assert.rejects(artifacts.writeFile({ path: '../bad', content: 'safe' }, current), status(400));
  await assert.rejects(artifacts.writeFile({ path: 'safe', content: '' }, current), status(400));
  await assert.rejects(artifacts.writeFile({ path: 'safe', content: 'x'.repeat(65537) }, current), status(400));
  await assert.rejects(artifacts.writeFile({ path: 'safe', content: 'safe' }, scope(id, run.id, bob)), status(409));
  const home = join(base, 'author-' + (await import('node:crypto')).createHash('sha256').update('alice').digest('hex'), 'session-state', 'sdk-a', 'files');
  try { await symlink(join(home, 'reports'), join(home, 'link'), 'dir'); }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') return; throw error; }
  await assert.rejects(artifacts.writeFile({ path: 'link/bad', content: 'safe' }, current), status(403));
  const outside = join(base, '..', 'outside');
  await mkdir(outside);
  const linked = join(base, '..', 'linked-sdk');
  try { await symlink(outside, linked, 'dir'); }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') return; throw error; }
  const linkedArtifacts = new Artifacts(store, undefined, { baseDirectory: linked });
  await assert.rejects(linkedArtifacts.writeFile({ path: 'bad', content: 'safe' }, current), status(403));
});

test('M-23 registry is immutable, scoped, deduplicated and separate from legacy artifacts/history', async t => {
  const { directory, base, store, sessions, id, run, artifacts } = await fixture(t);
  const current = scope(id, run.id);
  const a = await artifacts.registerSDK(current, 'sdk-a');
  assert.deepEqual(a, { sessionId: id, runId: run.id, sdkSessionId: 'sdk-a', actor: alice, createdAt: a.createdAt });
  assert.deepEqual(await artifacts.registerSDK(current, 'sdk-a'), a);
  assert.deepEqual(await new Artifacts(new Store(directory), undefined, { baseDirectory: base }).listSDK(current), [a]);
  await assert.rejects(artifacts.registerSDK(scope(id, run.id, bob), 'sdk-b'), status(409));
  await assert.rejects(artifacts.registerSDK(current, '../bad'), status(400));
  await assert.rejects(artifacts.registerSDK({ ...current, generation: 1 }, 'sdk-b'), status(409));
  await assert.rejects(artifacts.registerSDK(current, 'sdk-b', { actor: bob }), status(403));
  const foreign = (await sessions.create(bob)).id;
  const foreignRun = await sessions.submit(foreign, 'Bob', 'b', bob);
  await assert.rejects(artifacts.registerSDK(scope(foreign, foreignRun.id, bob), 'sdk-a'), status(409));
  assert.equal((await sessions.load(id)).sdkFiles, undefined);
  assert.equal(JSON.stringify(await sessions.load(id)).includes(base), false);
  const legacy = await artifacts.create({ requestId: 'legacy', title: 'Legacy', type: 'markdown', content: 'token=plain' }, current);
  assert.equal(legacy.content, 'token=[REDACTED]');
  await sessions.stop(id, run.id, alice);
  await assert.rejects(artifacts.registerSDK(current, 'sdk-stopped'), status(409));
  const resumed = await sessions.resume(id, run.id, alice);
  assert.deepEqual(await artifacts.registerSDK(scope(id, run.id, alice, resumed.generation), 'sdk-a'), a);
  await artifacts.registerSDK(scope(id, run.id, alice, resumed.generation), 'sdk-c');
  assert.deepEqual((await artifacts.listSDK(current)).map(item => item.sdkSessionId), ['sdk-a', 'sdk-c']);
});

test('M-24 merged protected file tree preserves collisions, original names, metadata and restart', async t => {
  const { directory, base, sessions, store, id, run, artifacts } = await fixture(t);
  await artifacts.registerSDK(scope(id, run.id), 'sdk-a');
  await output(base, alice, 'sdk-a', 'reports/report.md', 'unredacted token=plain');
  await output(base, alice, 'sdk-a', 'README.txt', 'hello');
  await sessions.claim(id, bob);
  const bobRun = await sessions.submit(id, 'Bob', 'b', bob);
  await sessions.stop(id, run.id, alice);
  await artifacts.registerSDK(scope(id, bobRun.id, bob), 'sdk-b');
  await output(base, bob, 'sdk-b', 'reports/report.md', 'Bob');
  await output(base, bob, 'sdk-b', 'reports/photo.png', Buffer.from([137, 80, 78, 71]));
  const reader = { sessionId: id, actor: bob, shared: true };
  const restored = new Artifacts(new Store(directory), undefined, { baseDirectory: base });
  const list = await restored.listFiles(reader);
  assert.equal(list.length, 4);
  const same = list.filter(item => item.path === 'reports/report.md');
  assert.equal(same.length, 2); assert.notEqual(same[0].id, same[1].id);
  assert.notEqual(same[0].displayName, same[1].displayName);
  assert.equal(same[0].name, 'report.md'); assert.equal(same[1].name, 'report.md');
  assert.deepEqual(same.map(item => item.actor.id).sort(), ['alice', 'bob']);
  assert.equal(same.find(item => item.actor.id === 'alice').displayName, 'report.md');
  assert.equal(same.find(item => item.actor.id === 'bob').displayName, 'report-2.md');
  assert.ok(same.every(item => item.modifiedAt && item.runId && item.sdkSessionId));
  assert.deepEqual((await restored.listFiles(reader)).map(item => item.id), list.map(item => item.id));
  const a = same.find(item => item.actor.id === 'alice');
  assert.equal((await restored.openFile(reader, a.id)).content, 'unredacted token=plain');
  assert.equal((await restored.openFile(reader, a.id, 'source')).content, 'unredacted token=plain');
  assert.equal((await restored.openFile(reader, `reports/${a.displayName}`)).content, 'unredacted token=plain');
  assert.equal((await restored.openFile(reader, encodeURIComponent(`reports/${a.displayName}`))).content, 'unredacted token=plain');
  assert.equal((await restored.openFile(reader, 'reports/report.md')).content, 'unredacted token=plain');
  assert.equal((await restored.openFile(reader, same.find(item => item.actor.id === 'bob').id)).content, 'Bob');
  assert.equal(JSON.stringify(list).includes(base), false);
  assert.equal(JSON.stringify(list).includes('token=plain'), false);
  const foreign = (await sessions.create(alice)).id;
  await assert.rejects(restored.openFile({ ...reader, sessionId: foreign }, a.id), status(404));
});

test('M-24 direct opens reject traversal, symlinks and unsupported executable content', async t => {
  const { base, id, run, artifacts } = await fixture(t);
  await artifacts.registerSDK(scope(id, run.id), 'sdk-a');
  await output(base, alice, 'sdk-a', 'safe.txt', 'safe');
  await output(base, alice, 'sdk-a', 'run.exe', 'MZ');
  await output(base, alice, 'sdk-a', 'unsafe.html', '<script>alert(1)</script>');
  const root = join(base, 'outside'); await mkdir(root, { recursive: true }); await writeFile(join(root, 'secret'), 'private');
  const fileRoot = join(await import('../src/artifacts/index.js').then(module => module.sdkHome(base, alice)), 'session-state', 'sdk-a', 'files');
  try { await symlink(join(root, 'secret'), join(fileRoot, 'link.txt'), process.platform === 'win32' ? 'file' : undefined); }
  catch (error) { if (process.platform !== 'win32' || error.code !== 'EPERM') throw error; }
  await symlink(root, join(fileRoot, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const reader = { sessionId: id, actor: alice, shared: true };
  const list = await artifacts.listFiles(reader);
  assert.deepEqual(list.map(item => item.name).sort(), ['run.exe', 'safe.txt', 'unsafe.html']);
  for (const value of ['../safe.txt', 'linked/secret', 'link.txt', 'missing', 'bad%2fpath', 'file:../../safe.txt']) await assert.rejects(artifacts.openFile(reader, value), status(404));
  for (const value of ['%2e%2e%2fsafe.txt', 'reports%2F..%2Fsafe.txt', '%252e%252e%252fsafe.txt', 'reports/%2e%2e/safe.txt']) await assert.rejects(artifacts.openFile(reader, value), status(404));
  await assert.rejects(artifacts.openFile(reader, list.find(item => item.name === 'run.exe').id), status(404));
  const html = await artifacts.openFile(reader, list.find(item => item.name === 'unsafe.html').id);
  assert.equal(html.kind, 'html'); assert.equal(html.content, '<script>alert(1)</script>');
});

test('M-25 standalone browser rendering isolates HTML, separates links and keeps source unredacted', async () => {
  const { renderFiles, renderFile, filePreviewDocument, fileUrl, fileRoute, highlightCode } = await import('../web/assets/files.js');
  const document = { createTextNode(text) { return text; }, createElement(tag) { return { tag, children: [], attrs: {}, setAttribute(key, value) { this.attrs[key] = value; }, append(...items) { this.children.push(...items); }, get textContent() { return (this.text || '') + this.children.map(item => typeof item === 'string' ? item : item.textContent).join(''); }, set textContent(value) { this.text = value; } }; } };
  const hostile = '<script>alert(1)</script><form action="https://evil.test"><input></form><img src="https://evil.test/x"><a href="https://safe.test">safe</a><a href="javascript:evil()">bad</a><style>@import "https://evil.test"</style><p onclick="evil()">hello</p>';
  const preview = filePreviewDocument(hostile);
  assert.doesNotMatch(preview, /<script|<form|<img|<style|onclick|evil\.test|javascript:/i);
  assert.match(preview, /default-src &#39;none&#39;/);
  assert.match(preview, /hello/);
  assert.match(preview, /<a href="https:\/\/safe\.test" target="_blank" rel="noopener noreferrer">safe<\/a>/);
  const rendered = renderFile(document, { id: 'file', sessionId: 'session', kind: 'html', name: 'index.html', content: hostile }, 'https://app.test/api/sessions/session/files/file?mode=source');
  const all = node => [node, ...node.children.flatMap(item => typeof item === 'string' ? [] : all(item))];
  const nodes = all(rendered);
  const frame = nodes.find(item => item.tag === 'iframe');
  assert.equal(frame.attrs.sandbox, 'allow-popups'); assert.equal(frame.attrs.referrerpolicy, 'no-referrer');
  assert.doesNotMatch(frame.attrs.srcdoc, /evil\.test|javascript:/);
  assert.ok(nodes.some(item => item.tag === 'a' && item.attrs.href === 'https://safe.test' && item.attrs.target === '_blank'));
  assert.ok(nodes.some(item => item.tag === 'a' && item.attrs.href.includes('mode=source')));
  assert.equal(fileUrl('javascript:evil()'), null);
  assert.equal(fileUrl('https://safe.test'), 'https://safe.test');
  assert.equal(fileRoute('session', 'file-'.padEnd(69, 'a')), `/sessions/session/files/file-${'a'.repeat(64)}`);
  assert.equal(fileRoute('session', { id: 'file', path: 'reports/report.md', displayName: 'report (alice).md' }), '/sessions/session/files/reports%2Freport%20(alice).md');
  const list = renderFiles(document, [{ id: 'file', name: 'index.html', displayName: 'index.html', path: 'index.html', kind: 'html', actor: alice }], 'session');
  assert.ok(all(list).some(item => item.tag === 'a' && item.attrs.href === '/sessions/session/files/index.html' && item.attrs.target === '_blank' && item.attrs.rel === 'noopener noreferrer'));
  const tree = renderFiles(document, [{ id: 'file', name: 'report.md', displayName: 'report.md', path: 'reports/nested/report.md', kind: 'markdown', actor: alice, modifiedAt: '2026-01-01' }], 'session');
  const directories = all(tree).filter(item => item.tag === 'details');
  assert.deepEqual(directories.map(item => item.attrs['data-file-directory']), ['reports', 'reports/nested']);
  assert.ok(directories.every(item => Object.hasOwn(item.attrs, 'open')));
  const file = all(tree).find(item => item.tag === 'a');
  assert.equal(file.textContent, 'report.md'); assert.match(file.attrs.title, /reports\/nested\/report.md · Alice · 2026-01-01/);
  assert.equal(file.attrs['aria-description'], file.attrs.title);
  const code = highlightCode(document, 'const value = "safe"; // comment\n42');
  assert.equal(code.textContent, 'const value = "safe"; // comment\n42');
  assert.ok(all(code).some(item => item.attrs.class === 'code-keyword' && item.textContent === 'const'));
  assert.ok(all(code).some(item => item.attrs.class === 'code-string' && item.textContent === '"safe"'));
  assert.ok(all(code).some(item => item.attrs.class === 'code-comment'));
  assert.ok(all(code).some(item => item.attrs.class === 'code-number' && item.textContent === '42'));
});

test('M-23 PostgreSQL registry fences ownership and admission and rolls back without false registration', async () => {
  const store = new PostgresStore('postgres://localhost/c5');
  const current = scope('session', 'run');
  const state = { actor: 'alice', login: 'Alice', state: 'active', generation: 0, admitted: true, fail: false, rows: [] };
  const calls = [];
  store.transaction = async (fn, readOnly) => {
    const client = { query: async (text, values) => {
      calls.push({ text, values, readOnly });
      if (text.startsWith('SELECT admitted')) return { rows: [{ admitted: state.admitted }] };
      if (text.startsWith('SELECT id FROM c5_sessions')) return { rowCount: 1 };
      if (text.startsWith('SELECT author_id')) return { rowCount: 1, rows: [{ author_id: state.actor, author_login: state.login, state: state.state, generation: state.generation }] };
      if (text.startsWith('SELECT pg_advisory')) return {};
      if (text.startsWith('SELECT * FROM c5_sdk_files WHERE sdk_session_id')) return { rowCount: state.rows.filter(row => row.sdk_session_id === values[0]).length, rows: state.rows.filter(row => row.sdk_session_id === values[0]) };
      if (text.startsWith('SELECT * FROM c5_sdk_files WHERE session_id')) return { rows: state.rows.filter(row => row.session_id === values[0]) };
      if (text.startsWith('INSERT INTO c5_sdk_files')) {
        if (state.fail) throw new Error('private database failure');
        state.rows.push({ sdk_session_id: values[0], session_id: values[1], run_id: values[2], actor_id: values[3], actor_login: values[4], created_at: new Date(values[5]) }); return {};
      }
      throw new Error(`unexpected SQL ${text}`);
    } };
    try { return await fn(client); } catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
  };
  const artifacts = new Artifacts(store);
  const registration = await artifacts.registerSDK({ ...current, checkAdmission: true }, 'sdk-a');
  assert.equal(registration.actor.id, 'alice');
  assert.deepEqual(await artifacts.registerSDK({ ...current, checkAdmission: true }, 'sdk-a'), registration);
  assert.deepEqual(await artifacts.listSDK({ ...current, checkAdmission: true }), [registration]);
  assert.ok(calls.some(call => call.text.includes('FOR UPDATE')));
  assert.ok(calls.some(call => call.text.includes('pg_advisory_xact_lock')));
  state.admitted = false;
  await assert.rejects(artifacts.registerSDK({ ...current, checkAdmission: true }, 'denied'), status(403));
  state.admitted = true; state.state = 'stopped';
  await assert.rejects(artifacts.registerSDK(current, 'stopped'), status(409));
  state.state = 'active'; state.actor = 'bob';
  await assert.rejects(artifacts.registerSDK(current, 'foreign'), status(409));
  state.actor = 'alice'; state.fail = true;
  await assert.rejects(artifacts.registerSDK(current, 'rollback'), error => error.status === 503 && error.message === 'Storage unavailable.');
  assert.equal(state.rows.length, 1);
  assert.ok(calls.some(call => call.readOnly && call.text.includes('ORDER BY ordinal')));
});
