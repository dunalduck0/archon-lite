import { sessions, utc, marks } from './home.js';
import { sidebar, signOut } from './sidebar.js';

const $ = selector => document.querySelector(selector);
const selected = () => location.hash.slice(1);
const filters = ['sort', 'creator', 'participant'];
let user, pending, previous, busy = false, epoch = 0, revision = 0;
let list = [];
const pendingKey = () => `acceptance:${user}`;
let retryId;

function pendingState(id, absent = false) {
  retryId = absent ? id : undefined;
  $('#acceptance').textContent = !id ? '' : absent ?
    'Acceptance pending: not found. Select the original destination and enter the original message to retry.' :
    'Acceptance pending. Checking saved work before another Send.';
  $('form button').textContent = absent ? 'Retry original' : 'Send';
  controls();
}

async function recover() {
  if (user !== 'live' || busy) return;
  const key = pendingKey();
  const id = localStorage.getItem(key);
  if (!id) {
    if ($('#acceptance').textContent) pendingState(null);
    return;
  }
  if (retryId === id) return;
  pendingState(id);
  await navigator.locks.request(key, { ifAvailable: true }, async lock => {
    if (!lock || localStorage.getItem(key) !== id) return;
    const saved = await request('/acceptance/' + encodeURIComponent(id));
    if (key !== pendingKey() || localStorage.getItem(key) !== id) return;
    if (saved === null) return pendingState(id, true);
    if (saved.requestId !== id || !/^[\da-f-]{36}$/.test(saved.sessionId)) throw Error('Unavailable');
    localStorage.removeItem(key);
    pendingState(null);
    $('textarea').value = '';
    location.hash = saved.sessionId;
  });
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function sessionLink(row) {
  const link = element('a', '');
  link.href = '#' + row.sessionId;
  if (row.sessionId === selected()) link.setAttribute('aria-current', 'page');
  const time = element('time', utc(row.activity));
  time.dateTime = row.activity;
  const title = user === 'live' && row.title.length > 80 ?
    row.title.slice(0, 80).replace(/[\uD800-\uDBFF]$/, '') + '…' : row.title;
  link.append(element('span', title, 'title'),
    element('small', `Creator ${row.creator} · Holder ${row.holder}`), time);
  for (const author of row.participants) {
    const avatar = element('span', author, 'avatar');
    avatar.title = `Participant ${author}`;
    link.append(avatar);
  }
  for (const { text, className } of marks(row)) link.append(element('span', text, className));
  return link;
}

// Only sanitized fields of the checked Markdown response enter this sink.
function formatted(html, className, prefix = '') {
  const node = element('div', prefix, className);
  node.insertAdjacentHTML('beforeend', html);
  return node;
}

function turn(row, occupied, earlier) {
  const card = document.createElement('article');
  card.append(element('small', `Author ${row.author}`), formatted(row.prompt, 'prompt'), element('small', row.status));
  if (row.author === 'live') {
    if (row.status === 'queued') card.append(element('p', earlier ?
      'Pending: waiting for earlier work in this session.' : 'Pending: waiting for available capacity.'));
    if (row.status === 'stopped') card.append(element('p', occupied ?
      'Resume is available when the session is free.' : 'Resume starts another attempt on this same run.'));
    if (row.status === 'running') card.append(element('small', `Attempt version ${row.version}`));
  }
  for (const item of row.questions) {
    card.append(formatted(item.question));
    if (item.answer) card.append(formatted(item.answer, 'answer', 'Answer: '));
  }
  const last = row.questions.at(-1);
  if (row.target) {
    const { repositoryId, paths, build, test, snapshot } = row.target;
    card.append(element('p', `${repositoryId} · ${paths.join(', ') || 'No edits'} · build ${build} · test ${test}`,
      'verification'), element('small', `Snapshot ${snapshot}`));
  }
  if (row.status === 'blocked') {
    const phase = row.target?.phase;
    const step = ['build', 'test'].includes(phase) ? `${phase} requested` : phase;
    card.append(element('p', `Last confirmed step: ${step ?? (last?.answer ? 'answer saved' : 'task accepted')}`));
  }
  if (row.status === 'waiting' && last?.answer && !row.target?.pr) card.append(element('p', 'Answer saved; awaiting capacity'));
  for (const note of row.notes) card.append(formatted(note, 'note', `Agent note · ${row.author}: `));
  if (row.reply) {
    if (row.author === 'live') card.append(element('small', 'Assistant'));
    card.append(formatted(row.reply, 'reply'));
  }
  if (row.error) card.append(element('p', row.error, 'error'));
  if (row.author !== user) return card;
  function action(label, extra = () => ({})) {
    const button = element('button', label);
    button.onclick = () => write('/control', {
      requestId: row.requestId, version: row.version, action: label.toLowerCase(), ...extra()
    });
    card.append(button);
  }
  if (row.status === 'waiting' && last && !last.answer) {
    const input = element('input', '');
    input.setAttribute('aria-label', 'Your answer');
    input.placeholder = 'Your answer';
    card.append(input);
    action('Answer', () => ({ questionId: last.id, answer: input.value }));
  }
  if (['running', 'waiting', 'blocked'].includes(row.status)) action('Stop');
  if (row.status === 'stopped' && !occupied) action('Resume');
  return card;
}

function deliveries(turns) {
  const menu = $('#prs');
  const rows = turns.filter(row => row.target?.pr);
  menu.hidden = !rows.length;
  if (!rows.length) {
    menu.open = false;
    menu.replaceChildren();
    return;
  }
  const states = ['merged', 'pending', 'stopped', 'failed', 'blocked'];
  const focus = new URLSearchParams(location.search).get('pr');
  let worst = 0;
  const entries = rows.map(({ requestId, author, text, status, target: { repositoryId, pr }, error }) => {
    const state = pr.merged ? 'merged' : !pr.open ? 'closed' : pr.draft ? 'draft' : 'open';
    const severity = error ? 'blocked' : status === 'stopped' ? status : pr.merged ? 'merged' :
      pr.ci === 'failed' || pr.review === 'changes' ? 'failed' : 'pending';
    worst = Math.max(worst, states.indexOf(severity));
    const next = error || (status === 'stopped' ? 'Stopped · Resume when free' :
      pr.merged ? 'Simulated merge confirmed' : status !== 'waiting' ? 'Delivery in progress' :
      pr.draft ? 'Waiting for ready status' : !pr.rules ? 'Waiting for branch permission' :
      pr.ci !== 'passed' ? 'Waiting for checks' : 'Waiting for approval');
    const entry = element('p', `synthetic/${repositoryId}#${pr.number} · ${text}\n${state} · CI ${pr.ci} · Review ${pr.review}` +
      ` · Threads ${pr.threads} · Author ${author} · Attempts ${pr.attempts}/3\nRun ${requestId}\nHead ${pr.head}\n${next}`);
    const link = element('a', `Open simulated PR #${pr.number}`);
    link.href = `/?pr=${encodeURIComponent(pr.number)}#${selected()}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    entry.append(document.createElement('br'), link);
    if (focus === String(pr.number)) entry.setAttribute('aria-current', 'true');
    return entry;
  });
  const summary = element('summary', `Simulated PRs (${rows.length}) · ${states[worst]}`);
  summary.prepend(element('span', '', `dot ${states[worst]}`));
  menu.replaceChildren(summary, ...entries);
  const current = menu.querySelector('[aria-current]');
  if (current && !menu.dataset.focused) {
    menu.dataset.focused = focus;
    menu.open = true;
    current.scrollIntoView({ block: 'center' });
  }
}

function conversation(turns) {
  deliveries(turns);
  const head = turns.find(row => !row.detached && ['running', 'waiting', 'blocked'].includes(row.status));
  const queue = turns.filter(row => row.status === 'queued');
  const nodes = [];
  if (head) nodes.push(element('h3', `Active · ${head.status}`), element('p', `${head.author} · ${head.text}`));
  if (queue.length) {
    const order = element('ol', '');
    for (const row of queue) order.append(element('li', `${row.author} · ${row.text}`));
    nodes.push(element('h3', `Queue · ${queue.length}`), order);
  }
  if (turns.length) nodes.push(element('h3', 'History'));
  $('section').replaceChildren(...nodes, ...turns.map(row => turn(row, head || queue.length, head || row !== queue[0])));
}

function renderList() {
  const params = new URLSearchParams(location.search);
  const ids = new Set(list.flatMap(row => [row.creator, row.holder, ...row.participants]));
  for (const name of filters) {
    const control = $('#' + name);
    const value = params.get(name);
    if (name !== 'sort') {
      control.replaceChildren(new Option('Everyone', ''), new Option('Me', 'me'), ...Array.from(ids, id => new Option(id, id)));
    }
    control.value = value ?? '';
    if (control.selectedIndex < 0) control.selectedIndex = 0;
  }
  const rows = sessions(list, user, $('#sort').value, $('#creator').value, $('#participant').value);
  const home = !selected();
  $('#heading').textContent = home ? 'New session' : 'Conversation';
  $('#directory').hidden = !home;
  const target = home ? $('#sessions') : $('nav');
  if (target.previousElementSibling !== $('#filters')) target.before($('#filters'));
  $('nav').replaceChildren(...rows.map(sessionLink));
  $('#sessions').replaceChildren(...(home ? rows.map(sessionLink) : []));
  if (home && !rows.length) $('#sessions').append(element('p', list.length ? 'No matching sessions.' : 'No sessions yet.'));
}

for (const name of filters) {
  $('#' + name).onchange = event => {
    const url = new URL(location.href);
    const value = event.target.value;
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
    history.pushState(null, '', url);
    renderList();
  };
}
sidebar();

function controls() {
  const id = selected();
  const row = list.find(item => item.sessionId === id);
  const mine = !id || row?.holder === user;
  $('#holder').textContent = row ? `Holder ${row.holder}` : '';
  $('#files').hidden = !row || user === 'live';
  $('#claim').hidden = !row || mine;
  $('#claim').disabled = busy;
  for (const button of document.querySelectorAll('article button')) button.disabled = busy;
  $('#repository').disabled = $('form button').disabled = $('textarea').disabled = busy || !mine;
  if (user === 'live' && $('#acceptance').textContent && !retryId) $('form button').disabled = true;
  $('#delivery').disabled = busy || !mine || !$('#repository').value;
}
$('#repository').onchange = () => {
  $('#delivery').checked = false;
  controls();
};

function resetTree() {
  $('#tree').hidden = true;
  $('#tree').replaceChildren();
  $('#files').setAttribute('aria-expanded', 'false');
}
$('#files').onclick = () => {
  $('#tree').hidden = !$('#tree').hidden;
  $('#files').setAttribute('aria-expanded', String(!$('#tree').hidden));
  refresh();
};

function tree(id, entries) {
  const open = new Set(Array.from(document.querySelectorAll('#tree details[open]'), node => node.dataset.path));
  const root = document.createDocumentFragment();
  const folders = new Map();
  for (const { path, author, modified, supported } of entries) {
    const parts = path.split('/');
    const name = parts.pop();
    let parent = root, key = '';
    for (const part of parts) {
      key += '/' + part;
      if (!folders.has(key)) {
        const folder = element('details', '');
        folder.dataset.path = key;
        folder.open = open.has(key);
        folder.append(element('summary', part));
        folders.set(key, folder);
        parent.append(folder);
      }
      parent = folders.get(key);
    }
    const leaf = element(supported ? 'a' : 'span', name);
    leaf.title = `Author ${author} · ${modified}`;
    if (supported) {
      leaf.href = `/sessions/${id}/files/` + path.split('/').map(encodeURIComponent).join('/');
      leaf.target = '_blank';
      leaf.rel = 'noopener noreferrer';
    }
    parent.append(leaf);
  }
  $('#tree').replaceChildren(root);
}

function clear() {
  resetTree();
  epoch++;
  revision++;
  user = previous = pending = undefined;
  retryId = undefined;
  $('#acceptance').textContent = '';
  busy = false;
  list = [];
  sidebar();
  $('#home').hidden = $('main').hidden = true;
  $('#login').hidden = false;
  $('#device').hidden = true;
  $('#usercode').textContent = '';
  $('#github-signin').disabled = false;
  $('#repository').length = 1;
  deliveries([]);
  $('#delivery').checked = false;
  $('#delivery').parentElement.hidden = true;
  $('#repository').parentElement.hidden = true;
  $('textarea').value = '';
  for (const selector of ['nav', '#sessions', 'section', '#holder', '#connection', '[role=alert]', '#creator', '#participant']) {
    $(selector).replaceChildren();
  }
}

async function request(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const value = await response.json();
  if (!response.ok) throw Error(value, { cause: response.status });
  return value;
}

async function refresh() {
  const current = ++revision;
  const id = selected();
  try {
    const me = await request('/me');
    if (current !== revision) return;
    if (user && user !== me) return clear();
    const [rows, turns, entries, repositories, delivery] = await Promise.all([
      request('/runs'), id ? request('/runs/' + encodeURIComponent(id) + '?markdown') : [],
      id && !$('#tree').hidden ? request(`/sessions/${encodeURIComponent(id)}/files`) : [],
      user ? null : request('/repositories'), user ? null : request('/delivery')
    ]);
    if (current !== revision || id !== selected()) return;
    if (!user) sidebar(me);
    user = me;
    if (user === 'live') void recover().catch(() => pendingState(true));
    if (repositories) {
      for (const repo of repositories) $('#repository').add(new Option(repo, repo));
      $('#repository').parentElement.hidden = !repositories.length;
      $('#delivery').parentElement.hidden = !delivery;
    }
    $('#connection').textContent = '';
    const history = JSON.stringify([id, turns]);
    const recent = JSON.stringify(rows);
    const files = JSON.stringify([id, entries]);
    if (files !== previous?.files) tree(id, entries);
    const changed = history !== previous?.history;
    if (!changed && previous.recent === recent && files === previous.files) return;
    previous = { history, recent, files };
    list = rows;
    $('#login').hidden = true;
    $('#home').hidden = $('main').hidden = false;
    $('#notice').textContent = user === 'live' ? 'Text sent to Copilot' : 'Shared · Stand-in replies';
    renderList();
    if (changed) conversation(turns);
    $('textarea').placeholder = id ? 'Add a follow-up…' : 'Write a message…';
    controls();
  } catch (error) {
    if (current !== revision) return;
    if (error.cause === 401) return clear();
    $('#connection').textContent = 'Cannot load history. Check Sessions or choose New session.';
    if (error.cause === 404) location.hash = '';
  }
}

for (let i = 1; i <= 11; i++) $('#account').add(new Option(`Member ${i}`, `member-${i}`));
window.addEventListener('storage', event => {
  if (user === 'live' && event.key === pendingKey()) pendingState(event.newValue);
  if (event.key === 'signedOut') {
    clear();
    history.replaceState(null, '', '/');
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted) { clear(); refresh(); }
});
async function devicePoll(interval) {
  await new Promise(resolve => setTimeout(resolve, Math.max(1, Number(interval) || 1) * 1000));
  const status = await request('/github/device');
  if (status.userCode || status.token || status.access_token || status.sessionToken || status.device_code) {
    $('#usercode').textContent = '';
    throw Error('Invalid');
  }
  if (status.status === 'granted') {
    $('#usercode').textContent = '';
    $('#device').hidden = true;
    await refresh();
    return;
  }
  if (status.status === 'pending') return devicePoll(status.interval || interval);
  $('#usercode').textContent = '';
  $('#device-status').textContent = status.status === 'denied' ? 'Sign-in denied.' :
    status.status === 'expired' ? 'That sign-in expired. Start again.' : 'Sign-in stopped. Start again.';
  $('#github-signin').disabled = false;
}
$('#github-signin').onclick = async () => {
  $('#github-signin').disabled = true;
  $('#device-status').textContent = '';
  try {
    const issued = await request('/github/device', {});
    if (issued.verificationUri !== 'https://github.com/login/device' || !issued.userCode) throw Error('Invalid');
    $('#verify').textContent = issued.verificationUri;
    $('#verify').href = issued.verificationUri;
    $('#usercode').textContent = issued.userCode;
    $('#device').hidden = false;
    $('#device-status').textContent = 'Waiting for GitHub approval.';
    await devicePoll(issued.interval);
  } catch {
    $('#usercode').textContent = '';
    $('#connection').textContent = 'Sign-in stopped. Start again.';
    $('#github-signin').disabled = false;
  }
};
fetch('/auth').then(response => response.ok ? response.json() : null).then(mode => {
  if (!mode?.github) return;
  $('#login label').hidden = true;
  $('#signin').hidden = true;
  $('#github-signin').hidden = false;
}).catch(() => {});
$('#signin').onclick = async () => {
  $('#signin').disabled = true;
  try {
    await request('/login', { account: $('#account').value });
    await refresh();
  } catch { $('#connection').textContent = 'Sign-in failed. Check membership and retry.'; }
  finally { $('#signin').disabled = false; }
};
$('#logout').onclick = async () => {
  clear();
  history.replaceState(null, '', '/');
  $('#signin').disabled = true;
  try {
    await signOut();
    $('#profile').append($('#logout'));
    $('#signin').disabled = false;
  } catch {
    $('#connection').textContent = 'Sign-out not confirmed. Retry sign-out.';
    $('#login').append($('#logout'));
  }
};

window.addEventListener('popstate', () => {
  resetTree();
  if (!user) return;
  renderList();
  previous = undefined;
  $('section').replaceChildren();
  deliveries([]);
  $('#delivery').checked = false;
  $('textarea').value = '';
  $('#repository').value = '';
  $('[role=alert]').textContent = '';
  controls();
  refresh();
});

async function write(path, body) {
  const current = epoch;
  const alert = $('[role=alert]');
  busy = true;
  controls();
  alert.textContent = '';
  try {
    const result = await request(path, body);
    if (current !== epoch) return;
    if (path === '/runs') {
      if (user === 'live') {
        if (result.requestId !== body.requestId || !result.sessionId) throw Error('Unavailable');
        localStorage.removeItem(pendingKey());
        pendingState(null);
      }
      pending = undefined;
      if ((selected() || undefined) !== body.sessionId) return;
      $('textarea').value = '';
      location.hash = result.sessionId;
    }
    await refresh();
  } catch (error) {
    if (current !== epoch) return;
    if (error.cause === 401) return clear();
    if (user === 'live' && path === '/runs') {
      if (![400, 413, 422].includes(error.cause)) return pendingState(body.requestId);
      localStorage.removeItem(pendingKey());
      pendingState(null);
    }
    alert.textContent = error.cause && error.cause < 500 ? error.message :
      'Not confirmed. Retry the same action to check.';
  } finally {
    if (current === epoch) {
      busy = false;
      controls();
    }
  }
}

$('#claim').onclick = () => write('/claim', { sessionId: selected() });
$('form').onsubmit = event => {
  event.preventDefault();
  if (busy) return;
  const text = $('textarea').value;
  const repositoryId = $('#repository').value || undefined;
  const delivery = $('#delivery').checked || undefined;
  const sessionId = selected() || undefined;
  if (!text.trim()) {
    $('[role=alert]').textContent = 'Enter a message.';
    return;
  }
  if (user === 'live') {
    $('textarea').value = '';
    const key = pendingKey();
    const retry = retryId;
    if (!navigator.locks) return pendingState(true);
    void navigator.locks.request(key, { ifAvailable: true }, async lock => {
      if (!lock || busy || key !== pendingKey()) return;
      const saved = localStorage.getItem(key);
      if ((saved ?? undefined) !== retry) return pendingState(saved);
      const requestId = saved ?? crypto.randomUUID();
      localStorage.setItem(key, requestId);
      pendingState(requestId);
      await write('/runs', { requestId, sessionId, text });
    }).catch(() => pendingState(true));
    return;
  }
  if (pending?.text !== text || pending.sessionId !== sessionId || pending.repositoryId !== repositoryId ||
      pending.delivery !== delivery) {
    pending = { requestId: crypto.randomUUID(), sessionId, text, repositoryId, delivery };
  }
  write('/runs', pending);
};

async function poll() {
  if (user || $('#login').hidden) await refresh();
  setTimeout(poll, 650);
}
poll();
