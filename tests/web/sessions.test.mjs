import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { query } from '../identity/helpers.mjs';
import { alice, bob, count, failRunInsert, newRequest } from '../sessions/helpers.mjs';
import { formFields, sessionsSite } from './helpers.mjs';

const repository = 'octo-org/hello-world';
const sessionPath = /^\/sessions\/([0-9a-f-]{36})$/;

async function createSession(browser, title, task = `Task for ${title}`) {
  const home = await browser.get('/');
  const { csrf, request } = formFields(home, '/sessions');
  const created = await browser.post('/sessions', { csrf, request, title, repository, task });
  assert.equal(created.status, 303, created.body);
  const id = created.location?.match(sessionPath)?.[1];
  assert.ok(id, created.location);
  return { id, form: { csrf, request, title, repository, task } };
}

async function submitTask(browser, id, task) {
  const page = await browser.get(`/sessions/${id}`);
  const { csrf, request } = formFields(page, `/sessions/${id}/tasks`);
  const form = { csrf, request, task };
  return { response: await browser.post(`/sessions/${id}/tasks`, form), form };
}

/** Session titles in the order the home page lists them. */
function listed(page) {
  return [...page.body.matchAll(/<a class="session-link" href="\/sessions\/[0-9a-f-]{36}(?:\?[^"]*)?">([^<]*)<\/a>/g)].map(match => match[1]);
}

/** The href of the first link labelled `label`, decoded from HTML. */
function linkTo(page, label) {
  const href = page.body.match(new RegExp(`<a (?:class="[^"]*" )?href="([^"]*)">${label}</a>`))?.[1];
  assert.ok(href, `link ${label}`);
  return decoded(href);
}

const decoded = attribute => attribute.replace(/&(?:amp|#38);/g, '&');

test('a member creates a session, queues tasks and reopens it by its real link', async t => {
  const { config, signIn } = await sessionsSite(t);
  const edge = await signIn(alice);
  const empty = await edge.get('/');
  assert.equal(empty.status, 200);
  assert.match(empty.body, /New session/);
  assert.match(empty.body, /No sessions yet/);
  assert.match(empty.body, /<div class="menu"><p>Signed in as <strong>alice<\/strong><\/p>/);

  const { id, form } = await createSession(edge, 'Add logging', 'Please add structured logging\nwith two lines');
  const page = await edge.get(`/sessions/${id}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1 id="title">Add logging<\/h1>/);
  assert.match(page.body, /<code>octo-org\/hello-world<\/code>/);
  assert.match(page.body, /Please add structured logging\nwith two lines/);
  assert.match(page.body, /Queued/);
  assert.match(page.body, /alice holds the turn/);

  // Refresh and resubmission: the queued task is durable and the retry returns the same session and run.
  assert.match((await edge.get(`/sessions/${id}`)).body, /Please add structured logging/);
  const retry = await edge.post('/sessions', form);
  assert.equal(retry.status, 303);
  assert.equal(retry.location, `/sessions/${id}`);
  const changed = await edge.post('/sessions', { ...form, task: 'Something else' });
  assert.equal(changed.status, 409);
  assert.match(changed.body, /already submitted with different content/);
  assert.equal(await count(config, 'sessions_sessions'), 1);
  assert.equal(await count(config, 'sessions_runs'), 1);

  const second = await submitTask(edge, id, 'Then add tests');
  assert.equal(second.response.status, 303);
  assert.equal(second.response.location, `/sessions/${id}`);
  assert.equal((await edge.post(`/sessions/${id}/tasks`, second.form)).location, `/sessions/${id}`);
  const conflict = await edge.post(`/sessions/${id}/tasks`, { ...second.form, task: 'Then add docs' });
  assert.equal(conflict.status, 409);
  assert.equal(await count(config, 'sessions_runs'), 2);
  const history = (await edge.get(`/sessions/${id}`)).body;
  assert.ok(history.indexOf('Please add structured logging') < history.indexOf('Then add tests'));
  assert.match(history, /Queued · 2/);

  const home = await edge.get('/');
  assert.deepEqual(listed(home), ['Add logging']);
  assert.match(home.body, new RegExp(`<a class="session-link" href="/sessions/${id}">Add logging</a>`));
  assert.match(home.body, /<img src="https:\/\/avatars\.githubusercontent\.com\/u\/583231\?s=40&amp;v=4" alt="alice"/);
  assert.match(home.body, /<time datetime="\d{4}-\d\d-\d\dT[^"]+Z">/);
  assert.match(home.body, /class="state state-queued">Queued</);
});

test('sort and filters live in the URL and exclude nonmatching sessions', async t => {
  const { config, signIn } = await sessionsSite(t);
  const aliceEdge = await signIn(alice);
  const bobEdge = await signIn(bob);
  const a1 = await createSession(aliceEdge, 'beta Alice shared');
  await createSession(aliceEdge, 'Alpha Alice only');
  await createSession(bobEdge, 'gamma Bob only');
  // A turn handoff (R9) is simulated directly so Bob takes part in Alice's session.
  await query(config, 'UPDATE sessions_sessions SET turn_holder_id = $1 WHERE id = $2', [bob.githubId, a1.id]);
  assert.equal((await submitTask(bobEdge, a1.id, 'Bob joins')).response.status, 303);

  assert.deepEqual(listed(await bobEdge.get('/')), ['beta Alice shared', 'gamma Bob only', 'Alpha Alice only']);
  assert.deepEqual(listed(await bobEdge.get('/?participant=me')), ['beta Alice shared', 'gamma Bob only']);
  assert.deepEqual(listed(await bobEdge.get('/?creator=me')), ['gamma Bob only']);
  assert.deepEqual(listed(await bobEdge.get(`/?creator=${alice.githubId}&participant=me`)), ['beta Alice shared']);
  assert.deepEqual(listed(await aliceEdge.get(`/?creator=me&participant=${bob.githubId}`)), ['beta Alice shared']);
  assert.deepEqual(listed(await aliceEdge.get('/?participant=me&creator=4242')), []);
  assert.deepEqual(listed(await aliceEdge.get('/?sort=title&order=asc')), ['Alpha Alice only', 'beta Alice shared', 'gamma Bob only']);
  assert.deepEqual(listed(await aliceEdge.get('/?sort=title&order=desc')), ['gamma Bob only', 'beta Alice shared', 'Alpha Alice only']);
  assert.deepEqual(listed(await aliceEdge.get('/?sort=created&order=asc')), ['beta Alice shared', 'Alpha Alice only', 'gamma Bob only']);
  assert.deepEqual(listed(await aliceEdge.get('/?sort=title')), ['Alpha Alice only', 'beta Alice shared', 'gamma Bob only']);
  assert.deepEqual(listed(await aliceEdge.get('/?sort=&order=&creator=&participant=')), listed(await aliceEdge.get('/')));

  const view = await bobEdge.get('/?sort=title&order=desc&creator=me&participant=me');
  assert.match(view.body, /<form method="get" action="\/" class="filters">/);
  assert.match(view.body, /<select name="sort"[^>]*>[\s\S]*<option value="title" selected>Title<\/option>/);
  assert.match(view.body, /<select name="order"[^>]*>[\s\S]*<option value="desc" selected>Descending<\/option>/);
  assert.match(view.body, /<select name="creator"><option value="">Anyone<\/option><option value="me" selected>Me<\/option><option value="\d+">/);
  assert.match(view.body, /<select name="participant"><option value="">Anyone<\/option><option value="me" selected>Me<\/option><option value="\d+">/);
  assert.match(view.body, new RegExp(`<option value="${alice.githubId}">alice</option>`));
  const filtered = await aliceEdge.get(`/?creator=${bob.githubId}`);
  assert.match(filtered.body, new RegExp(`<select name="creator"[^>]*>[\\s\\S]*?<option value="${bob.githubId}" selected>bob</option>`));
  // A member chosen by ID who has no sessions stays selected, so Apply keeps the same filter.
  assert.match((await aliceEdge.get('/?participant=4242')).body, /<select name="participant">[^]*?<option value="4242" selected>#4242<\/option><\/select>/);

  for (const bad of ['/?sort=rank', '/?order=up', '/?creator=alice', '/?participant=0', '/?creator=me&creator=me']) {
    const response = await aliceEdge.get(bad);
    assert.equal(response.status, 400, bad);
    assert.doesNotMatch(response.body, /Alice shared|Bob only/);
  }
});

test('opening a session and returning keeps the sort and filters', async t => {
  const { signIn } = await sessionsSite(t);
  const aliceEdge = await signIn(alice);
  const bobEdge = await signIn(bob);
  const { id } = await createSession(aliceEdge, 'beta Alice');
  await createSession(aliceEdge, 'Alpha Alice');
  await createSession(bobEdge, 'gamma Bob');
  const start = '/?sort=title&order=desc&creator=me';
  const home = await aliceEdge.get(start);
  assert.deepEqual(listed(home), ['beta Alice', 'Alpha Alice']);

  const open = linkTo(home, 'beta Alice');
  assert.equal(open, `/sessions/${id}?sort=title&order=desc&creator=me`);
  const page = await aliceEdge.get(open);
  assert.equal(page.status, 200);
  const back = linkTo(page, 'Sessions');
  assert.deepEqual(listed(await aliceEdge.get(back)), ['beta Alice', 'Alpha Alice']);

  // Queuing a task from that page returns to it with the view still attached.
  const action = page.body.match(/<form method="post" action="([^"]*)" class="panel task-form">/)?.[1];
  assert.equal(decoded(action), `/sessions/${id}/tasks?sort=title&order=desc&creator=me`);
  const { csrf, request } = formFields(page, action);
  const queued = await aliceEdge.post(decoded(action), { csrf, request, task: 'Next step' });
  assert.equal(queued.status, 303);
  assert.equal(queued.location, open);

  // The default view adds nothing, and an unusable view falls back to the default list.
  assert.equal(linkTo(await aliceEdge.get('/?sort=activity&order=desc'), 'beta Alice'), `/sessions/${id}`);
  assert.equal(linkTo(await aliceEdge.get(`/sessions/${id}?sort=rank`), 'Sessions'), '/');
});

test('signed-out, unadmitted and cross-site requests reveal nothing and change nothing', async t => {
  const { config, signIn, browser } = await sessionsSite(t);
  const edge = await signIn(alice);
  const { id } = await createSession(edge, 'Private title', 'Private task text');
  const sessionPage = await edge.get(`/sessions/${id}`);
  const { csrf, request } = formFields(sessionPage, `/sessions/${id}/tasks`);
  const homeFields = formFields(await edge.get('/'), '/sessions');

  const reveal = /Private title|Private task text/;
  async function revealsNothing(visitor) {
    const home = await visitor.get('/');
    assert.equal(home.status, 200);
    assert.match(home.body, /Sign in with GitHub/);
    assert.doesNotMatch(home.body, reveal);
    for (const path of [`/sessions/${id}`, '/sessions/00000000-0000-4000-8000-000000000000', '/sessions/nope', '/?creator=me']) {
      const response = await visitor.get(path);
      assert.ok([200, 303].includes(response.status), path);
      if (response.status === 303) assert.equal(response.location, '/');
      assert.doesNotMatch(response.body, reveal);
    }
    assert.equal((await visitor.post(`/sessions/${id}/tasks`, { csrf, request, task: 'intruder' })).status, 403);
    assert.equal((await visitor.post('/sessions', { ...homeFields, title: 'intruder', repository, task: 'intruder' })).status, 403);
  }
  await revealsNothing(browser());

  // Cross-site, missing or foreign form tokens are refused even with a valid sign-in.
  const forged = [
    await edge.post(`/sessions/${id}/tasks`, { csrf, request, task: 'forged' }, { 'sec-fetch-site': 'cross-site' }),
    await edge.post(`/sessions/${id}/tasks`, { csrf, request, task: 'forged' }, { origin: 'https://attacker.example' }),
    await edge.post(`/sessions/${id}/tasks`, { request, task: 'forged' }),
    await edge.post(`/sessions/${id}/tasks`, { csrf: formFields(sessionPage, '/auth/sign-out').csrf, request, task: 'forged' }),
    await edge.request(`/sessions/${id}/tasks`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `csrf=${csrf}&request=${request}&task=forged` }),
    await edge.post('/sessions', { ...homeFields, csrf: 'x'.repeat(43), title: 'forged', repository, task: 'forged' })
  ];
  for (const response of forged) assert.equal(response.status, 403);
  assert.equal((await edge.get(`/sessions/${id}/tasks`)).status, 405);
  assert.equal((await edge.get('/sessions')).status, 405);

  // Another member reads the shared session but cannot submit without the turn.
  const bobEdge = await signIn(bob);
  const bobView = await bobEdge.get(`/sessions/${id}`);
  assert.equal(bobView.status, 200);
  assert.match(bobView.body, /Private task text/);
  assert.match(bobView.body, /alice holds the turn/);
  assert.doesNotMatch(bobView.body, new RegExp(`action="/sessions/${id}/tasks"`));
  const bobCsrf = formFields(await bobEdge.get('/'), '/sessions').csrf;
  const refused = await bobEdge.post(`/sessions/${id}/tasks`, { csrf: bobCsrf, request: newRequest(), task: 'Bob without the turn' });
  assert.equal(refused.status, 403);
  assert.match(refused.body, /Only the member holding the turn/);
  assert.equal((await bobEdge.get('/sessions/00000000-0000-4000-8000-000000000000')).status, 404);

  // Removed from the roster, the same browser sees and changes nothing.
  await query(config, 'DELETE FROM identity_members WHERE github_id = $1', [alice.githubId]);
  await revealsNothing(edge);
  assert.equal(await count(config, 'sessions_messages'), 1);
  assert.equal(await count(config, 'sessions_sessions'), 1);
});

test('a task still arriving when its sender signs out is refused and not stored', async t => {
  const { config, base, signIn } = await sessionsSite(t);
  const edge = await signIn(alice);
  const { id } = await createSession(edge, 'Slow');
  const page = await edge.get(`/sessions/${id}`);
  const { csrf, request } = formFields(page, `/sessions/${id}/tasks`);
  const body = new URLSearchParams({ csrf, request, task: 'sent after sign-out' }).toString();
  const slow = http.request(`${base}/sessions/${id}/tasks`, {
    method: 'POST',
    headers: {
      cookie: [...edge.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body), 'sec-fetch-site': 'same-origin', origin: 'null'
    }
  });
  const answered = new Promise((resolve, reject) => {
    slow.on('response', response => {
      response.resume();
      resolve(response.statusCode);
    });
    slow.on('error', reject);
  });
  slow.write(body.slice(0, 10));
  // The server authenticates on the headers, then waits for the rest of the body.
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await edge.post('/auth/sign-out', { csrf: formFields(page, '/auth/sign-out').csrf })).status, 303);
  slow.end(body.slice(10));
  assert.equal(await answered, 403);
  assert.equal(await count(config, 'sessions_messages', 'body = $1', ['sent after sign-out']), 0);
});

test('content is escaped, redacted and withheld when it cannot be checked', async t => {
  const { config, signIn } = await sessionsSite(t);
  const edge = await signIn(alice);
  const { id } = await createSession(edge, '<script>alert(1)</script>', 'Use PGPASSWORD=hunter2-very-secret-value <img src=x onerror=alert(2)>');
  const page = await edge.get(`/sessions/${id}`);
  assert.doesNotMatch(page.body, /<script>alert|<img src=x/);
  assert.match(page.body, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.match(page.body, /&#60;img src=x onerror=alert\(2\)&#62;/);
  assert.doesNotMatch(page.body, /hunter2-very-secret-value/);
  assert.doesNotMatch((await edge.get('/')).body, /<script>alert/);

  const { response } = await submitTask(edge, id, 'x'.repeat(16_385));
  assert.equal(response.status, 422);
  assert.match(response.body, /could not be checked for secrets/);
  assert.doesNotMatch(response.body, /xxxxxxxxxx/);
  const empty = await submitTask(edge, id, '   ');
  assert.equal(empty.response.status, 400);
  assert.equal(await count(config, 'sessions_messages'), 1);
});

test('a submission that fails to commit both records returns no success and leaves nothing (#96)', async t => {
  const { config, signIn } = await sessionsSite(t);
  const edge = await signIn(alice);
  const { id } = await createSession(edge, 'Atomic');
  const page = await edge.get(`/sessions/${id}`);
  const { csrf, request } = formFields(page, `/sessions/${id}/tasks`);
  await failRunInsert(config, request);
  const failed = await edge.post(`/sessions/${id}/tasks`, { csrf, request, task: 'never acknowledged' });
  assert.equal(failed.status, 503);
  assert.equal(failed.location, null);
  assert.doesNotMatch(failed.body, /never acknowledged|simulated/);
  assert.equal(await count(config, 'sessions_messages', 'body = $1', ['never acknowledged']), 0);
  assert.equal(await count(config, 'sessions_runs', 'request_id = $1', [request]), 0);
  assert.doesNotMatch((await edge.get(`/sessions/${id}`)).body, /never acknowledged/);
});

test('browser controls stay available when Sessions is unavailable', async t => {
  const { signIn } = await sessionsSite(t, { sessions: () => null });
  const edge = await signIn(alice);
  const home = await edge.get('/');
  assert.equal(home.status, 503);
  assert.match(home.body, /Sessions are unavailable/);
  assert.match(home.body, /<form method="post" action="\/auth\/sign-out">/);
  const fields = formFields(home, '/auth/sign-out');
  assert.equal((await edge.post('/auth/sign-out', { csrf: fields.csrf })).status, 303);
});
