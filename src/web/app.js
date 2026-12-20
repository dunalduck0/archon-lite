const $ = selector => document.querySelector(selector);
const selected = () => location.hash.slice(1);
const filters = ['sort', 'creator', 'participant'];
let user, pending, previous, busy = false, epoch = 0, revision = 0;
let list = [];

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function recent(row) {
  const link = element('a', '');
  link.href = '#' + row.sessionId;
  if (row.sessionId === selected()) link.setAttribute('aria-current', 'page');
  link.append(element('span', row.title, 'title'),
    element('small', `Creator ${row.creator} · Holder ${row.holder}`),
    element('time', `${row.status} · ${row.activity} UTC`));
  return link;
}

// Only sanitized fields of the checked Markdown response enter this sink.
function formatted(html, className, prefix = '') {
  const node = element('div', prefix, className);
  node.insertAdjacentHTML('beforeend', html);
  return node;
}

function turn(row, occupied) {
  const card = document.createElement('article');
  card.append(element('small', `Author ${row.author}`), formatted(row.prompt, 'prompt'), element('small', row.status));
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
  if (row.status === 'waiting' && last.answer) card.append(element('p', 'Answer saved; awaiting capacity'));
  for (const note of row.notes) card.append(formatted(note, 'note', `Agent note · ${row.author}: `));
  if (row.reply) card.append(formatted(row.reply, 'reply'));
  if (row.error) card.append(element('p', row.error, 'error'));
  if (row.author !== user) return card;
  function action(label, extra = () => ({})) {
    const button = element('button', label);
    button.onclick = () => write('/control', {
      requestId: row.requestId, version: row.version, action: label.toLowerCase(), ...extra()
    });
    card.append(button);
  }
  if (row.status === 'waiting' && !last.answer) {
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

function conversation(turns) {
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
  $('section').replaceChildren(...nodes, ...turns.map(row => turn(row, head || queue.length)));
}

function renderList() {
  const params = new URLSearchParams(location.search);
  const ids = new Set(list.flatMap(row => [row.creator, row.holder, ...row.participants]));
  for (const name of filters) {
    const control = $('#' + name);
    const value = params.get(name);
    if (name !== 'sort') {
      control.replaceChildren(new Option('Everyone', ''), ...Array.from(ids, id => new Option(id, id)));
    }
    control.value = value ?? '';
    if (control.selectedIndex < 0) control.selectedIndex = 0;
  }
  const [field, direction] = $('#sort').value.split('-');
  const creator = $('#creator').value, participant = $('#participant').value;
  const rows = list.filter(row => (!creator || creator === row.creator) &&
    (!participant || row.participants.includes(participant)));
  rows.sort((a, b) => a[field].localeCompare(b[field]) * (direction === 'asc' ? 1 : -1));
  $('nav').replaceChildren(...rows.map(recent));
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
$('#theme').value = localStorage.theme || 'system';
$('#theme').onchange = () => {
  document.documentElement.dataset.theme = localStorage.theme = $('#theme').value;
};
$('#theme').onchange();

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
}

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
  busy = false;
  list = [];
  $('#home').hidden = $('main').hidden = true;
  $('#login').hidden = false;
  $('#repository').length = 1;
  $('#repository').parentElement.hidden = true;
  $('textarea').value = '';
  for (const selector of ['nav', 'section', '#identity', '#holder', '#connection', '[role=alert]', '#creator', '#participant']) {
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
    const [rows, turns, entries, repositories] = await Promise.all([
      request('/runs'), id ? request('/runs/' + encodeURIComponent(id) + '?markdown') : [],
      id && !$('#tree').hidden ? request(`/sessions/${encodeURIComponent(id)}/files`) : [],
      user ? null : request('/repositories')
    ]);
    if (current !== revision || id !== selected()) return;
    user = me;
    if (repositories) {
      for (const repo of repositories) $('#repository').add(new Option(repo, repo));
      $('#repository').parentElement.hidden = !repositories.length;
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
    $('#identity').textContent = `Signed in as ${user}`;
    $('#logout').hidden = user === 'live';
    $('#notice').textContent = user === 'live' ? 'Text sent to Copilot' : 'Shared · Stand-in replies';
    renderList();
    if (changed) conversation(turns);
    $('#heading').textContent = id ? 'Conversation' : 'New task';
    $('textarea').placeholder = id ? 'Add a follow-up…' : 'Write a message…';
    controls();
  } catch (error) {
    if (current !== revision) return;
    if (error.cause === 401) return clear();
    $('#connection').textContent = 'Cannot load history. Check Sessions or choose New task.';
    if (error.cause === 404) location.hash = '';
  }
}

for (let i = 1; i <= 10; i++) $('#account').add(new Option(`Member ${i}`, `member-${i}`));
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
    await request('/logout', {});
    $('#home').insertBefore($('#logout'), $('.new'));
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
  $('#repository').value = '';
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
      pending = undefined;
      if ((selected() || undefined) !== body.sessionId) return;
      $('textarea').value = '';
      location.hash = result.sessionId;
    }
    await refresh();
  } catch (error) {
    if (current !== epoch) return;
    if (error.cause === 401) return clear();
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
  const text = $('textarea').value;
  const repositoryId = $('#repository').value || undefined;
  const sessionId = selected() || undefined;
  if (!text.trim()) {
    $('[role=alert]').textContent = 'Enter a message.';
    return;
  }
  if (pending?.text !== text || pending.sessionId !== sessionId || pending.repositoryId !== repositoryId) {
    pending = { requestId: crypto.randomUUID(), sessionId, text, repositoryId };
  }
  write('/runs', pending);
};

async function poll() {
  if (user || $('#login').hidden) await refresh();
  setTimeout(poll, 650);
}
poll();
