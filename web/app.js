const content = document.querySelector('#content');
const error = document.querySelector('#error');
let current;
let revision = 0;
let pending = false;
let shared = false;
let identity;
function requestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function node(tag, text, className) { const value = document.createElement(tag); if (text !== undefined) value.textContent = text; if (className) value.className = className; return value; }
function showError(text) { error.hidden = !text; error.textContent = text || ''; }
async function api(path, method = 'GET', data) {
  const result = await fetch(path, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const body = await result.json();
  if (!result.ok) { const value = new Error(body.error || 'Service unavailable.'); value.status = result.status; throw value; }
  return body;
}
function button(text, action, className) { const value = node('button', text, className); value.type = 'button'; value.addEventListener('click', action); return value; }
function mode(run) {
  const label = node('small', run.mode === 'fixture' ? `Fixture mode — ${run.reason}` : `SDK mode — ${run.reason}`, 'muted');
  return label;
}
function renderRun(run, id) {
  const article = node('article');
  article.append(node('h3', 'Task'), node('p', run.task), node('p', run.state, 'run-state'), mode(run));
  if (shared) article.append(node('p', run.author ? `Author: ${run.author.login || run.author.id}` : 'Author: legacy/unattributed', 'muted'));
  if (run.reason && run.state !== 'active' && run.state !== 'completed') article.append(node('p', run.reason));
  for (const event of run.events) article.append(node(event.type === 'result' ? 'pre' : 'p', event.text));
  if (run.state === 'active' && (!shared || run.author?.id === identity.actor.id)) article.append(button('Stop', async () => { try { await api(`/api/sessions/${id}/runs/${run.id}/stop`, 'POST', {}); await refresh(); } catch (e) { showError(e.message); } }, 'stop'));
  if (shared && run.state === 'stopped' && run.author?.id === identity.actor.id) article.append(button('Resume', async () => { try { await api(`/api/sessions/${id}/runs/${run.id}/resume`, 'POST', {}); await refresh(); } catch (e) { showError(e.message); } }, 'resume'));
  return article;
}
function renderSession(value) {
  const area = content.querySelector('#runs');
  const snapshot = JSON.stringify([value.runs, value.turnHolder]);
  if (area.dataset.snapshot === snapshot) return;
  area.dataset.snapshot = snapshot;
  area.replaceChildren(...value.runs.map(run => renderRun(run, value.id)));
  const holder = content.querySelector('#turn');
  if (holder) holder.textContent = value.turnHolder ? `Turn holder: ${value.turnHolder.login || value.turnHolder.id}` : 'Turn holder: unclaimed';
  const claim = content.querySelector('#claim');
  if (claim) claim.disabled = value.turnHolder?.id === identity.actor.id;
  const queued = content.querySelector('#queue');
  if (queued) queued.textContent = `Queue: ${value.runs.filter(run => run.state === 'queued').sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0)).map(run => run.author?.login || run.author?.id || 'legacy').join(', ') || 'empty'}`;
  content.querySelector('#submit').disabled = shared ? value.turnHolder?.id !== identity.actor.id : value.runs.some(run => run.state === 'active');
}
async function refresh() {
  if (!current || pending) return;
  pending = true;
  try { const data = await api(`/api/sessions/${current}`); renderSession(data); showError(''); }
  catch (e) { if (shared && (e.status === 401 || e.status === 403)) { location.reload(); return; } showError(e.message); }
  finally { pending = false; }
}
async function home() {
  content.replaceChildren(node('h2', 'Sessions'));
  content.append(button('New session', async () => {
    try { const value = await api('/api/sessions', 'POST', {}); location.assign(`/sessions/${value.id}`); } catch (e) { showError(e.message); }
  }));
  const list = node('ul'); content.append(list);
  const data = await api('/api/sessions');
  for (const session of data.sessions) {
    const entry = node('li'); const link = node('a', `Session ${session.id}`); link.href = `/sessions/${session.id}`; entry.append(link); list.append(entry);
  }
  if (!data.sessions.length) list.append(node('li', 'No sessions yet.'));
}
async function session(id) {
  current = id;
  content.replaceChildren(node('h2', 'Session'), node('p', id, 'muted'));
  if (shared) {
    const turn = node('p', 'Turn holder: unclaimed', 'muted'); turn.id = 'turn';
    const queued = node('p', 'Queue: empty', 'muted'); queued.id = 'queue';
    const claim = button('Claim turn', async () => { try { await api(`/api/sessions/${id}/claim`, 'POST', {}); await refresh(); } catch (e) { showError(e.message); } }); claim.id = 'claim';
    content.append(turn, queued, claim);
  }
  const form = node('form'); const label = node('label', 'Task'); label.htmlFor = 'task';
  const input = node('textarea'); input.id = 'task'; input.maxLength = 4000; input.required = true;
  const submit = node('button', 'Submit task'); submit.id = 'submit'; submit.type = 'submit';
  form.append(label, input, submit); content.append(form);
  const runs = node('section'); runs.id = 'runs'; content.append(runs);
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (!input.value.trim()) { showError('Task must not be blank.'); return; }
    submit.disabled = true;
    try { await api(`/api/sessions/${id}/tasks`, 'POST', { task: input.value, requestId: requestId() }); input.value = ''; await refresh(); }
    catch (e) { showError(e.message); }
    finally { await refresh(); }
  });
  await refresh();
}
async function route() {
  const mark = ++revision;
  const match = location.pathname.match(/^\/sessions\/([A-Za-z0-9_-]{1,80})$/);
  current = undefined;
  try {
    try { identity = await api('/api/identity'); shared = true; } catch (e) { if (e.status !== 404) throw e; }
    if (!shared) document.querySelector('header p').textContent = 'Standalone operator mode';
    if (shared) {
      const header = document.querySelector('header');
      const actor = node('p', `Actor: ${identity.actor.login || identity.actor.id}`);
      const roster = node('p', `Admitted roster: ${identity.roster.map(item => item.login || item.id).join(', ')}`);
      header.append(actor, roster, button('Sign out', async () => {
        try { await api('/auth/logout', 'POST', {}); location.assign('/'); } catch (e) { showError(e.message); }
      }));
    }
    if (match) await session(match[1]); else if (location.pathname === '/') await home(); else throw new Error('Not found.'); if (mark !== revision) return;
  }
  catch (e) { showError(e.message); }
}
route();
setInterval(refresh, 500);
window.addEventListener('online', refresh);
window.addEventListener('focus', refresh);
window.addEventListener('pageshow', refresh);
