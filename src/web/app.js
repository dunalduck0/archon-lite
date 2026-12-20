const $ = selector => document.querySelector(selector);
const selected = () => location.hash.slice(1);
let previous, pending;

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function recent(row) {
  const link = element('a', row.title);
  link.href = '#' + row.sessionId;
  if (row.sessionId === selected()) link.setAttribute('aria-current', 'page');
  link.append(element('time', `${row.status} · ${row.activity} UTC`));
  return link;
}

function turn(row) {
  const card = document.createElement('article');
  card.append(element('p', row.text, 'prompt'), element('small', row.status));
  if (row.reply) card.append(element('p', row.reply, 'reply'));
  if (row.error) card.append(element('p', row.error, 'error'));
  return card;
}

async function read(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error();
  return response.json();
}

let revision = 0;
async function refresh() {
  const current = ++revision;
  const id = selected();
  try {
    const [list, turns] = await Promise.all([
      read('/runs'), id ? read('/runs/' + encodeURIComponent(id)) : []
    ]);
    if (current !== revision || id !== selected()) return;
    $('#connection').textContent = '';
    const snapshot = JSON.stringify([id, list, turns]);
    if (snapshot === previous) return;
    previous = snapshot;
    $('nav').replaceChildren(...list.map(recent));
    $('section').replaceChildren(...turns.map(turn));
    $('#heading').textContent = id ? 'Conversation' : 'New task';
    $('textarea').placeholder = id ? 'Add a follow-up…' : 'Write a message to Copilot…';
  } catch {
    if (current === revision) $('#connection').textContent = 'Cannot load history. Check Sessions or choose New task.';
  }
}

window.addEventListener('hashchange', () => {
  previous = undefined;
  $('section').replaceChildren();
  $('textarea').value = '';
  $('[role=alert]').textContent = '';
  refresh();
});

$('form').onsubmit = async event => {
  event.preventDefault();
  const text = $('textarea').value;
  const sessionId = selected() || undefined;
  const alert = $('[role=alert]');
  if (!text.trim()) {
    alert.textContent = 'Enter a message.';
    return;
  }
  if (pending?.text !== text || pending.sessionId !== sessionId) {
    pending = { requestId: crypto.randomUUID(), sessionId, text };
  }
  $('button').disabled = $('textarea').disabled = true;
  alert.textContent = '';
  try {
    const response = await fetch('/runs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending)
    });
    const result = await response.json();
    if (!response.ok) {
      alert.textContent = result;
      return;
    }
    pending = undefined;
    if ((selected() || undefined) !== sessionId) return;
    $('textarea').value = '';
    location.hash = result.sessionId;
    await refresh();
  } catch {
    alert.textContent = 'Submission not confirmed. Send the same message again to check.';
  } finally {
    $('button').disabled = $('textarea').disabled = false;
  }
};

async function poll() {
  await refresh();
  setTimeout(poll, 650);
}
poll();
