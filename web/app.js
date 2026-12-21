import { renderArtifact } from './assets/artifacts.js';
import { renderFiles, renderFile, fileAPI, fileRoute, highlightCode } from './assets/files.js';

const content = document.querySelector('#content');
const error = document.querySelector('#error');
const rail = document.querySelector('#rail');
const railToggle = document.querySelector('#rail-toggle');
const railAccount = document.querySelector('#rail-account');
let current;
let sessionData;
let sessionCursor;
const answerDrafts = new Map();
let revision = 0;
let pending = false;
let shared = false;
let identity;
let filesPending = false;
let lastFiles = 0;
let railManual = false;
let submissionError = '';
const narrow = window.matchMedia('(max-width: 760px)');
function railVisible() { return document.body.dataset.rail ? document.body.dataset.rail === 'expanded' : !narrow.matches; }
function syncRail() {
  const open = railVisible();
  railToggle.textContent = open ? 'Collapse navigation' : 'Expand navigation';
  railToggle.setAttribute('aria-expanded', String(open));
}
railToggle.addEventListener('click', () => { railManual = true; document.body.dataset.rail = railVisible() ? 'collapsed' : 'expanded'; syncRail(); });
if (narrow.addEventListener) narrow.addEventListener('change', () => { if (!railManual) syncRail(); });
else if (narrow.addListener) narrow.addListener(() => { if (!railManual) syncRail(); });
syncRail();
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
  if (!result.ok) { const value = new Error(body.error || 'Service unavailable.'); value.status = result.status; value.reload = body.reload; throw value; }
  return body;
}
function button(text, action, className) { const value = node('button', text, className); value.type = 'button'; value.addEventListener('click', action); return value; }
function avatar(actor) {
  const name = actor?.login || actor?.id || 'Operator';
  const value = node('span', undefined, 'avatar'); value.dataset.avatar = actor?.id || 'operator'; value.title = name; value.setAttribute('role', 'img'); value.setAttribute('aria-label', name);
  const initials = name.trim().split(/[\s_-]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('') || '?';
  const fallback = node('span', initials); fallback.setAttribute('aria-hidden', 'true'); value.append(fallback);
  const url = typeof actor?.avatarUrl === 'string' && /^https:\/\/avatars\.githubusercontent\.com\/[A-Za-z0-9_./?=&%-]+$/.test(actor.avatarUrl) ? actor.avatarUrl : /^\d{1,20}$/.test(actor?.id || '') ? `https://avatars.githubusercontent.com/u/${actor.id}?s=64&v=4` : '';
  if (url) {
    const image = node('img'); image.src = url; image.alt = ''; image.width = 32; image.height = 32; image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove()); value.append(image);
  }
  return value;
}
function renderRail() {
  railAccount.replaceChildren();
  const home = rail.querySelector('#rail-home');
  home.setAttribute('aria-current', location.pathname === '/' ? 'page' : 'false');
  if (!shared) {
    railAccount.append(node('p', 'Standalone operator', 'muted'));
    return;
  }
  const actor = identity.actor;
  const name = actor.login || actor.id;
  railAccount.append(node('p', `Actor: ${name}`), node('p', `Admitted roster: ${identity.roster.map(item => item.login || item.id).join(', ')}`, 'muted'));
  const toggle = button('', () => { const open = menu.hidden; menu.hidden = !open; toggle.setAttribute('aria-expanded', String(open)); }, 'account-toggle');
  toggle.setAttribute('aria-label', `Account: ${name}`); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', 'account-menu'); toggle.setAttribute('aria-haspopup', 'true');
  toggle.append(avatar(actor), node('span', name));
  const menu = node('div', undefined, 'account-menu'); menu.id = 'account-menu'; menu.hidden = true;
  const escape = event => { if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); menu.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); } };
  toggle.addEventListener('keydown', escape); menu.addEventListener('keydown', escape);
  menu.append(node('p', name, 'account-login'));
  menu.append(button('Theme', () => { const selected = rail.querySelector('[data-theme-choice][aria-pressed=true]') || rail.querySelector('[data-theme-choice]'); selected?.focus(); }));
  const logout = node('form'); logout.action = '/auth/logout'; logout.method = 'post';
  const signout = node('button', 'Sign out'); signout.type = 'submit'; logout.append(signout);
  logout.addEventListener('submit', async event => {
    event.preventDefault();
    try { await api('/auth/logout', 'POST', {}); current = undefined; content.replaceChildren(); location.assign('/'); } catch (e) { showError(e.message); }
  });
  menu.append(logout);
  for (const item of railAccount.children) item.dataset.identity = 'true';
  for (const item of [toggle, menu]) item.dataset.identity = 'true';
  railAccount.append(toggle, menu);
}
function dateTime(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return;
  const time = node('time'); time.dateTime = value; time.textContent = new Date(value).toLocaleString(); time.title = value; return time;
}
function stateLabel(value) { return typeof value === 'string' && value ? value[0].toUpperCase() + value.slice(1) : 'Empty'; }
function homeIndicators(session) {
  const indicators = node('div', undefined, 'session-indicators');
  const state = node('span', `State: ${stateLabel(session.status)}`, 'session-state'); state.dataset.sessionState = session.status || 'empty'; indicators.append(state);
  const activity = node('span', 'Last activity: ', 'muted'); const time = dateTime(session.activityAt); if (time) activity.append(time); else activity.append(node('span', 'unknown')); indicators.append(activity);
  if (session.creator) indicators.append(node('span', `Creator: ${session.creator.login || session.creator.id}`, 'muted'));
  const participants = node('span', undefined, 'session-participants');
  for (const participant of session.participants || []) {
    const item = avatar(participant); item.dataset.participant = participant.id; item.setAttribute('aria-label', `Member avatar: ${participant.login || participant.id}`); participants.append(item);
  }
  if (participants.children.length) indicators.append(participants);
  const marks = node('span', undefined, 'session-pr-marks'); marks.setAttribute('aria-label', 'Pull requests'); indicators.append(marks);
  return { indicators, marks };
}
async function homePRs(session, marks, active) {
  try {
    const value = await api(`/api/sessions/${session.id}/pull-requests`);
    if (!active() || !marks.isConnected) return;
    for (const item of value.pullRequests || []) {
      const status = prStatus(item); const dot = node('span', undefined, `pr-dot pr-${status}`); dot.dataset.prStatus = status;
      dot.title = `PR ${item.pr?.number || ''}: ${status}`.replace(' :', ':'); dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', dot.title); marks.append(dot);
    }
  } catch (e) { if (active() && marks.isConnected && e.status === 503) { const dot = node('span', 'PRs unavailable', 'muted'); dot.dataset.prStatus = 'unavailable'; marks.append(dot); } }
}
function mode(run) {
  const label = node('small', run.mode === 'fixture' ? `Fixture mode — ${run.reason}` : `SDK mode — ${run.reason}`, 'muted');
  return label;
}
function conversation(text, result = false) {
  const value = String(text ?? '');
  if (!/(?:^|\n)\s*(?:#{1,6}\s|[-*+]\s|>\s|`{3,}|~{3,})|`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\([^\)\n]*\)/m.test(value)) return node(result ? 'pre' : 'p', value);
  const area = renderArtifact(document, { type: 'markdown', content: value });
  for (const link of area.querySelectorAll('a')) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
  for (const code of area.querySelectorAll('pre')) code.replaceWith(highlightCode(document, code.textContent));
  return area;
}
function renderRun(run, id) {
  const article = node('article');
  const state = node('p', stateLabel(run.state), 'run-state'); state.dataset.runState = run.state;
  article.append(node('h3', 'Task'), node('p', run.task), state, mode(run));
  if (shared) article.append(node('p', run.author ? `Author: ${run.author.login || run.author.id}` : 'Author: legacy/unattributed', 'muted'));
  if (run.reason && run.state !== 'active' && run.state !== 'completed') article.append(node('p', run.reason));
  if (run.lastConfirmedStep) article.append(node('p', `Last confirmed step: ${run.lastConfirmedStep}`, 'last-confirmed'));
  if (run.state === 'waiting' && run.blocker === 'author_answer') article.append(node('p', 'Waiting for author answer', 'muted'));
  for (const question of run.questions || (run.question ? [run.question] : [])) {
    const entry = node('section', undefined, 'author-question');
    entry.append(node('p', `Author question: ${question.text}`));
    if (question.answer) entry.append(node('p', `Author answer: ${question.answer.text}`));
    if (question.state === 'pending' && run.state === 'waiting' && (!shared || run.author?.id === identity.actor.id)) {
      const key = `${id}:${run.id}:${question.requestId}`;
      const draft = answerDrafts.get(key) || { requestId: requestId(), text: '' }; answerDrafts.set(key, draft);
      const form = node('form'); const label = node('label', 'Author answer'); const input = node('textarea'); input.id = `answer-${run.id}`; label.htmlFor = input.id; input.required = true; input.maxLength = 4000; input.value = draft.text;
      input.addEventListener('input', () => { draft.text = input.value; });
      const submit = node('button', 'Answer'); submit.type = 'submit';
      form.append(label, input, submit);
      form.addEventListener('submit', async event => {
        event.preventDefault(); if (!input.value.trim()) { showError('Answer must not be blank.'); return; }
        submit.disabled = true;
        try { await api(`/api/sessions/${id}/runs/${run.id}/answer`, 'POST', { requestId: draft.requestId, text: input.value }); answerDrafts.delete(key); await refresh(); }
        catch (e) { showError(e.message); submit.disabled = false; }
      });
      entry.append(form);
    }
    article.append(entry);
  }
  for (const event of run.events) article.append(conversation(event.text, event.type === 'result'));
  if ((run.state === 'active' || run.state === 'blocked' || run.state === 'waiting' && (run.following || run.blocker === 'author_answer')) && (!shared || run.author?.id === identity.actor.id)) article.append(button('Stop', async () => { try { await api(`/api/sessions/${id}/runs/${run.id}/stop`, 'POST', {}); await refresh(); } catch (e) { showError(e.message); } }, 'stop'));
  if (run.state === 'stopped' && (!shared || run.author?.id === identity.actor.id)) article.append(button('Resume', async () => { try { await api(`/api/sessions/${id}/runs/${run.id}/resume`, 'POST', {}); await refresh(); } catch (e) { showError(e.message); } }, 'resume'));
  return article;
}
const prStates = ['passing', 'unknown', 'pending', 'failing', 'blocked'];
function prStatus(item) {
  const lifecycle = item.lifecycle || {}; const blockers = lifecycle.gateBlockers || [];
  const state = lifecycle.state || item.prState;
  if (item.state === 'blocked') return 'blocked';
  if (item.mergedSha || item.follow?.state === 'merged') return 'passing';
  if (item.follow?.state === 'blocked') return 'blocked';
  if (item.ci === 'failing' || blockers.some(value => ['checks_failing', 'changes_requested', 'branch_behind', 'branch_blocked', 'blocking_threads'].includes(value))) return 'failing';
  if (state === 'merged') return 'passing';
  if (item.follow?.state === 'waiting' || item.state === 'pending' || item.ci === 'pending' || blockers.some(value => ['checks_pending', 'review_pending', 'review_requested'].includes(value))) return 'pending';
  if (item.state === 'head_changed' || state === 'head_changed' || !item.ci || item.ci === 'unknown' || blockers.length || state === 'closed' || state === 'unknown') return 'unknown';
  return item.ci === 'passing' ? 'passing' : 'unknown';
}
function prURL(item) {
  const number = item.pr?.number; const repository = item.repository;
  if (!Number.isSafeInteger(number) || number < 1 || typeof repository !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository) || repository.split('/')[1].startsWith('.') && repository.split('/')[1] !== '.github') return;
  const url = `https://github.com/${repository}/pull/${number}`;
  if (item.pr.url === url) return url;
}
function prText(parent, label, value, className) {
  parent.append(node('span', `${label}: `, 'muted'));
  parent.append(node('span', value || 'unknown', className));
}
function prGroup(parent, label, items, render) {
  const group = node('div', undefined, 'pr-group');
  group.append(node('h4', label));
  if (!items.length) group.append(node('p', 'None reported', 'muted'));
  else {
    const list = node('ul');
    for (const item of items) { const row = node('li'); render(row, item); list.append(row); }
    group.append(list);
  }
  parent.append(group);
}
function prEntry(item) {
  const row = node('li', undefined, 'pr-entry'); const summary = node('p', undefined, 'pr-summary');
  if (item.pr?.number) summary.append(node('span', `${item.repository}#${item.pr.number}`, 'pr-reference'));
  else summary.append(node('span', item.repository || 'unknown', 'pr-reference'));
  const url = prURL(item);
  if (url) {
    const link = node('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.setAttribute('aria-label', 'Open');
    link.append(node('span', item.title || 'unknown', 'pr-title'), node('span', 'Open', 'pr-open')); summary.append(link);
  } else summary.append(node('span', item.title || 'unknown', 'pr-title'));
  prText(summary, 'State', item.state);
  prText(summary, 'PR state', item.lifecycle?.state || item.prState);
  prText(summary, 'CI', item.ci);
  prText(summary, 'Actor', item.actor?.login || item.actor?.id);
  prText(summary, 'Head', item.headSha, 'pr-reference');
  if (item.observedHeadSha || item.lifecycle?.observedHeadSha) prText(summary, 'Observed head', item.observedHeadSha || item.lifecycle.observedHeadSha, 'pr-reference');
  if (item.mergedSha) {
    prText(summary, 'Merged SHA', item.mergedSha, 'pr-reference');
    if (item.mergeHeadSha) prText(summary, 'Tested head', item.mergeHeadSha, 'pr-reference');
  }
  row.append(summary);
  if (item.follow) {
    const follow = node('p', undefined, 'pr-follow');
    prText(follow, 'Follow', item.follow.state);
    if (item.pr?.number) prText(follow, 'Last confirmed step', `PR #${item.pr.number} opened${item.headSha ? ` at ${item.headSha}` : ''}`);
    if (item.follow.blocker) prText(follow, 'Blocker', item.follow.blocker);
    if (item.follow.nextAction) prText(follow, 'Next action', item.follow.nextAction);
    if (item.follow.observedHeadSha) prText(follow, 'Follow observed head', item.follow.observedHeadSha, 'pr-reference');
    row.append(follow);
  }
  if (item.lifecycle) {
    const lifecycle = item.lifecycle;
    prGroup(row, 'Checks', lifecycle.checks || [], (line, check) => {
      line.append(node('span', check.required ? 'Required' : 'Optional', 'muted'), node('span', check.name), node('span', check.state || 'unknown'));
    });
    prGroup(row, 'Reviews', lifecycle.reviews || [], (line, review) => { line.append(node('span', review.author), node('span', review.state || 'unknown')); });
    prGroup(row, 'Review requests', lifecycle.reviewRequests || [], (line, request) => { line.append(node('span', request.login || request.name)); if (request.type === 'team') line.append(node('span', request.type, 'muted')); });
    prGroup(row, 'Blockers', lifecycle.gateBlockers || [], (line, blocker) => { line.append(node('span', blocker)); });
  }
  return row;
}
function renderSession(value) {
  const area = content.querySelector('#runs');
  const snapshot = JSON.stringify([value.runs, value.turnHolder, value.notes]);
  if (area.dataset.snapshot === snapshot) return;
  area.dataset.snapshot = snapshot;
  area.replaceChildren(...value.runs.map(run => renderRun(run, value.id)));
  const notes = content.querySelector('#notes');
  if (notes) {
    const items = (value.notes || []).map(note => {
      const article = node('article');
      article.append(node('p', `Author: ${note.author?.login || note.author?.id || 'unknown'}`, 'muted'), node('pre', note.text));
      return article;
    });
    notes.replaceChildren(node('h3', 'Notes'), ...items);
  }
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
  try {
    let data;
    if (sessionCursor && sessionData) {
      try {
        const result = await api(`/api/sessions/${current}/replay?cursor=${encodeURIComponent(sessionCursor)}`);
        data = sessionData; sessionCursor = result.cursor;
        for (const delta of result.deltas) {
          if (delta.type === 'run') {
            const index = data.runs.findIndex(run => run.id === delta.run.id);
            if (index < 0) data.runs.push({ events: [], ...delta.run });
            else {
              const run = data.runs[index];
              for (const key of ['reason', 'queueOrder', 'blocker']) if (!Object.hasOwn(delta.run, key)) delete run[key];
              Object.assign(run, delta.run);
              if (delta.run.question) {
                const items = run.questions || (run.questions = []);
                const previous = items.findIndex(item => item.requestId === delta.run.question.requestId);
                if (previous < 0) items.push(delta.run.question); else items[previous] = delta.run.question;
              }
            }
          } else if (delta.type === 'event') {
            const run = data.runs.find(item => item.id === delta.runId);
            if (run && !run.events.some(item => item.seq === delta.event.seq)) run.events.push(delta.event);
          } else if (delta.type === 'note') {
            const notes = data.notes || (data.notes = []);
            if (!notes.some(item => item.id === delta.note.id)) notes.push(delta.note);
          } else if (delta.type === 'turn') data.turnHolder = delta.turnHolder;
        }
        data.cursor = sessionCursor;
      } catch (e) { if (e.status !== 404 || !e.reload) throw e; sessionCursor = undefined; }
    }
    if (!sessionCursor) { data = await api(`/api/sessions/${current}`); sessionData = data; sessionCursor = data.cursor; }
    renderSession(data); await renderPRs(current); if (content.querySelector('#files-panel')?.hidden === false) await refreshFiles(current); showError(submissionError);
  }
  catch (e) { if (shared && (e.status === 401 || e.status === 403)) { current = undefined; content.replaceChildren(); location.reload(); return; } showError(e.message); }
  finally { pending = false; }
}
async function refreshFiles(id) {
  const panel = content.querySelector('#files-panel');
  if (!panel || panel.hidden || filesPending || Date.now() - lastFiles < 1500) return;
  filesPending = true;
  try {
    const data = await api(fileAPI(id));
    if (current !== id || !panel.isConnected) return;
    const snapshot = JSON.stringify(data.files || []);
    if (panel.dataset.snapshot === snapshot) return;
    panel.dataset.snapshot = snapshot;
    const area = renderFiles(document, data.files || [], id);
    for (const link of area.querySelectorAll('a')) safeLink(link);
    panel.replaceChildren(area);
  } catch (e) { if (current === id && panel.isConnected) { if (e.status === 401 || e.status === 403) throw e; panel.replaceChildren(node('p', e.message, 'muted')); } }
  finally { filesPending = false; lastFiles = Date.now(); }
}
async function renderPRs(id) {
  const area = content.querySelector('#pull-requests');
  if (!area) return;
  try {
    const value = await api(`/api/sessions/${id}/pull-requests?live=1`);
    if (current !== id || !area.isConnected) return;
    const items = value.pullRequests || [];
    const snapshot = JSON.stringify(items);
    area.querySelector('.pr-unavailable')?.remove();
    if (area.dataset.snapshot === snapshot) return;
    area.dataset.snapshot = snapshot;
    area.hidden = !items.length; area.replaceChildren();
    if (!items.length) return;
    const heading = node('h3'); const toggle = button(`PRs (${items.length})`, () => {
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(expanded)); list.hidden = !expanded; area.dataset.expanded = String(expanded);
    });
    const status = items.map(prStatus).reduce((worst, value) => prStates.indexOf(value) > prStates.indexOf(worst) ? value : worst, 'passing');
    const dot = node('span', undefined, `pr-dot pr-${status}`); dot.dataset.status = status; dot.setAttribute('aria-hidden', 'true');
    toggle.setAttribute('aria-description', `Worst PR status: ${status}`);
    toggle.append(dot); heading.append(toggle); area.append(heading);
    const list = node('ul'); list.id = 'pr-list'; list.hidden = area.dataset.expanded === 'false'; toggle.setAttribute('aria-expanded', String(!list.hidden)); toggle.setAttribute('aria-controls', list.id);
    for (const item of items) list.append(prEntry(item));
    area.append(list);
  } catch (e) { if (e.status !== 503) throw e; if (current === id && area.isConnected && !area.hidden && !area.querySelector('.pr-unavailable')) area.append(node('p', 'Pull requests unavailable.', 'pr-unavailable muted')); }
}
const homeKeys = ['search', 'creator', 'participant', 'status', 'repository', 'from', 'to', 'sort', 'direction'];
function select(id, labelText, options, selected) {
  const label = node('label', labelText); label.htmlFor = id;
  const value = node('select'); value.id = id; value.name = id;
  for (const [key, text] of options) { const option = node('option', text); option.value = key; value.append(option); }
  if (selected && ![...value.options].some(option => option.value === selected)) {
    const text = id === 'status' ? selected.split(',').map(item => options.find(([key]) => key === item.trim().toLowerCase())?.[1] || item).join(', ') : selected;
    const option = node('option', text); option.value = selected; value.append(option);
  }
  value.value = selected || '';
  return [label, value];
}
function homeParams() {
  const url = new URL(location.href); const sort = url.searchParams.get('sort') || url.searchParams.get('sortBy') || 'activity';
  return Object.fromEntries(homeKeys.map(key => [key, (key === 'search' ? url.searchParams.get('search') || url.searchParams.get('q') : key === 'sort' ? sort : key === 'direction' ? url.searchParams.get('direction') || url.searchParams.get('order') : url.searchParams.get(key)) || (key === 'sort' ? 'activity' : key === 'direction' ? (sort === 'title' ? 'asc' : 'desc') : '')]));
}
function homeUrl(form) {
  const url = new URL(location.href);
  for (const key of ['q', 'sortBy', 'order']) url.searchParams.delete(key);
  for (const key of homeKeys) {
    const value = form.elements.namedItem(key)?.value || '';
    if (value && !(key === 'sort' && value === 'activity') && !(key === 'direction' && value === 'desc')) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url;
}
async function home() {
  content.replaceChildren(node('h2', 'Sessions'));
  const box = node('section', undefined, 'new-session-box'); box.id = 'new-session-box';
  const heading = node('h3', 'New session'); box.append(heading);
  const start = node('form'); start.id = 'new-session-form';
  const label = node('label', 'First task'); label.htmlFor = 'first-task';
  const input = node('textarea'); input.id = 'first-task'; input.name = 'task'; input.maxLength = 4000; input.placeholder = 'What should the agent do?';
  const submitTask = node('button', 'New session'); submitTask.type = 'submit';
  start.append(label, input, submitTask); box.append(start); content.append(box);
  start.addEventListener('submit', async event => {
    event.preventDefault(); submitTask.disabled = true;
    try {
      const value = await api('/api/sessions', 'POST', {});
      if (input.value.trim()) await api(`/api/sessions/${value.id}/tasks`, 'POST', { task: input.value, requestId: requestId() });
      location.assign(`/sessions/${value.id}`);
    } catch (e) { showError(e.message); submitTask.disabled = false; }
  });
  const params = homeParams();
  const form = node('form'); form.id = 'discovery';
  const searchLabel = node('label', 'Search'); searchLabel.htmlFor = 'search';
  const search = node('input'); search.id = 'search'; search.name = 'search'; search.type = 'search'; search.value = params.search;
  form.append(searchLabel, search);
  const actors = [['', 'Anyone'], ['me', 'Me'], ...(shared ? identity.roster.map(actor => [actor.id, actor.login || actor.id]) : [])];
  form.append(...select('creator', 'Creator', actors, params.creator), ...select('participant', 'Participant', actors, params.participant));
  form.append(...select('status', 'Status', [['', 'Any status'], ['empty', 'Empty'], ['active', 'Active'], ['queued', 'Queued'], ['stopped', 'Stopped'], ['blocked', 'Blocked'], ['waiting', 'Waiting'], ['completed', 'Completed'], ['failed', 'Failed'], ['interrupted', 'Interrupted']], params.status));
  for (const [id, label] of [['repository', 'Repository']]) {
    const text = node('label', label); text.htmlFor = id;
    const input = node('input'); input.id = id; input.name = id; input.type = 'text'; input.value = params[id]; form.append(text, input);
  }
  for (const [id, label] of [['from', 'From'], ['to', 'To']]) {
    const text = node('label', label); text.htmlFor = id;
    const input = node('input'); input.id = id; input.name = id; input.type = 'date'; input.value = params[id]; form.append(text, input);
  }
  form.append(...select('sort', 'Sort', [['activity', 'Activity'], ['created', 'Created'], ['title', 'Title']], params.sort), ...select('direction', 'Direction', [['asc', 'Ascending'], ['desc', 'Descending']], params.direction));
  const submit = node('button', 'Search'); submit.type = 'submit'; form.append(submit);
  const list = node('ul'); content.append(form, list);
  let timer;
  let latest = 0;
  const update = () => {
    clearTimeout(timer);
    const url = homeUrl(form);
    if (url.href !== location.href) history.pushState({}, '', url);
    return load();
  };
  async function load() {
    const mark = ++latest;
    try {
      const query = new URL(location.href).searchParams;
      const data = await api(`/api/sessions${query.size ? `?${query}` : ''}`);
      if (mark !== latest) return;
      list.replaceChildren();
      for (const session of data.sessions) {
        const entry = node('li'); const link = node('a', session.title === session.id ? `Session ${session.id}` : session.title);
        link.href = `/sessions/${session.id}`; const { indicators, marks } = homeIndicators(session);
        entry.append(link, indicators); list.append(entry);
        homePRs(session, marks, () => mark === latest);
      }
      if (!data.sessions.length) list.append(node('li', query.size ? 'No matching sessions.' : 'No sessions yet.'));
      showError('');
    } catch (e) { if (mark === latest) showError(e.message); }
  }
  form.addEventListener('submit', event => { event.preventDefault(); update(); });
  for (const field of form.querySelectorAll('select, input[type=date]')) field.addEventListener('change', update);
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 250); });
  await load();
}
async function session(id) {
  current = id;
  sessionData = undefined; sessionCursor = undefined;
  lastFiles = 0;
  content.replaceChildren(node('h2', 'Session'), node('p', id, 'muted'));
  const artifacts = node('a', 'Artifacts'); artifacts.href = `/sessions/${id}/artifacts`; content.append(artifacts);
  const panel = node('section'); panel.id = 'files-panel'; panel.hidden = true;
  const files = button('Files', () => {
    const open = panel.hidden; panel.hidden = !open; files.setAttribute('aria-expanded', String(open));
    if (open) { lastFiles = 0; refreshFiles(id); }
  });
  files.setAttribute('aria-controls', panel.id); files.setAttribute('aria-expanded', 'false');
  panel.append(ordinaryLink('All files', `/sessions/${id}/files`));
  content.append(files, panel);
  const prs = node('section'); prs.id = 'pull-requests'; prs.hidden = true; content.append(prs);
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
  const notes = node('section'); notes.id = 'notes'; content.append(notes);
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (!input.value.trim()) { showError('Task must not be blank.'); return; }
    submit.disabled = true; submissionError = ''; showError('');
    try { await api(`/api/sessions/${id}/tasks`, 'POST', { task: input.value, requestId: requestId() }); input.value = ''; await refresh(); }
    catch (e) { submissionError = e.message; showError(submissionError); submit.disabled = false; }
  });
  await refresh();
}
function ordinaryLink(text, href) { const link = node('a', text); link.href = href; return link; }
function safeLink(target, rel = 'noopener noreferrer') { target.target = '_blank'; target.rel = rel; return target; }
function fileSelector(value) { try { return decodeURIComponent(value); } catch { return value; } }
async function fileList(id) {
  content.replaceChildren(node('h2', 'SDK Files'), ordinaryLink('Session', `/sessions/${id}`));
  const data = await api(fileAPI(id));
  const area = renderFiles(document, data.files || [], id);
  for (const link of area.querySelectorAll('a')) safeLink(link);
  content.append(area);
}
async function fileDetail(id, selector) {
  content.replaceChildren(node('h2', 'SDK File'), ordinaryLink('Files', `/sessions/${id}/files`), ordinaryLink('Session', `/sessions/${id}`));
  const value = fileSelector(selector);
  const response = await fetch(fileAPI(id, value, 'preview'));
  let file;
  if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
    const data = await api(fileAPI(id));
    file = (data.files || []).find(item => item.id === value || item.path === value || item.displayName === value);
    if (!file) throw new Error('SDK file not found.');
  } else {
    file = await response.json();
    if (!response.ok) { const issue = new Error(file.error || 'Service unavailable.'); issue.status = response.status; throw issue; }
  }
  const name = file.displayName || file.name || value;
  content.querySelector('h2').textContent = name;
  content.append(node('p', `${file.path || name} · ${file.actor?.login || file.actor?.id || 'unknown'} · ${file.modifiedAt || ''}`, 'muted'));
  const source = file.kind === 'image' ? fileAPI(id, file.id || value, 'source') : `${fileRoute(id, file.id || value)}?mode=source`;
  const body = renderFile(document, file, source);
  if (['markdown', 'html'].includes(file.kind)) {
    const controls = node('div', undefined, 'file-modes'); controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', 'File view');
    const raw = node('pre', file.content); raw.id = 'file-code'; raw.hidden = true;
    const preview = button('Preview', () => show(false)); const code = button('Code', () => show(true));
    preview.setAttribute('aria-pressed', 'true'); code.setAttribute('aria-pressed', 'false');
    const children = [...body.children].filter(item => item.tagName !== 'A' || item.textContent !== 'Source');
    const show = rawMode => {
      for (const item of children) item.hidden = rawMode;
      raw.hidden = !rawMode; preview.setAttribute('aria-pressed', String(!rawMode)); code.setAttribute('aria-pressed', String(rawMode));
    };
    controls.append(preview, code); content.append(controls); body.append(raw);
    if (new URL(location.href).searchParams.get('mode') === 'source') show(true);
  }
  for (const link of body.querySelectorAll('a')) safeLink(link);
  content.append(body);
}
function artifactAttribution(value) {
  const area = node('p', `Actor: ${value.actor?.login || value.actor?.id || 'unknown'} · Run: ${value.runId} · Created: ${value.createdAt}`, 'muted');
  return area;
}
async function artifactList(id) {
  content.replaceChildren(node('h2', 'Artifacts'), ordinaryLink('Session', `/sessions/${id}`));
  const params = new URL(location.href).searchParams;
  const query = params.size ? `?${params}` : '';
  const data = await api(`/api/sessions/${id}/artifacts${query}`);
  const list = node('ul'); list.id = 'artifacts';
  for (const value of data.artifacts) {
    const item = node('li');
    item.append(ordinaryLink(value.title, `/sessions/${id}/artifacts/${value.id}`), node('p', value.type, 'muted'), artifactAttribution(value));
    list.append(item);
  }
  if (!data.artifacts.length) list.append(node('li', 'No artifacts.'));
  content.append(list);
  const limit = Number(params.get('limit') || 20); const offset = Number(params.get('offset') || 0);
  if (offset) content.append(ordinaryLink('Previous', `/sessions/${id}/artifacts?limit=${limit}&offset=${Math.max(0, offset - limit)}`));
  if (data.artifacts.length === limit) content.append(ordinaryLink('Next', `/sessions/${id}/artifacts?limit=${limit}&offset=${offset + limit}`));
}
async function artifactDetail(id, artifactId) {
  content.replaceChildren(node('h2', 'Artifact'), ordinaryLink('Artifacts', `/sessions/${id}/artifacts`), ordinaryLink('Session', `/sessions/${id}`));
  const value = await api(`/api/sessions/${id}/artifacts/${artifactId}`);
  content.querySelector('h2').textContent = value.title;
  content.append(node('p', value.type, 'muted'), artifactAttribution(value));
  const body = node('section'); body.id = 'artifact-content'; body.append(renderArtifact(document, value)); content.append(body);
}
async function route() {
  const mark = ++revision;
  const match = location.pathname.match(/^\/sessions\/([A-Za-z0-9_-]{1,80})$/);
  const artifacts = location.pathname.match(/^\/sessions\/([A-Za-z0-9_-]{1,80})\/artifacts(?:\/([A-Za-z0-9_-]{1,80}))?$/);
  const files = location.pathname.match(/^\/sessions\/([A-Za-z0-9_-]{1,80})\/files(?:\/(.+))?$/);
  current = undefined;
  submissionError = '';
  showError('');
  try {
    try { identity = await api('/api/identity'); shared = true; } catch (e) { if (e.status !== 404) throw e; }
    if (!shared) document.querySelector('#mode').textContent = 'Standalone operator mode';
    renderRail();
    if (match) await session(match[1]); else if (artifacts) { if (artifacts[2]) await artifactDetail(artifacts[1], artifacts[2]); else await artifactList(artifacts[1]); } else if (files) { if (files[2]) await fileDetail(files[1], files[2]); else await fileList(files[1]); } else if (location.pathname === '/') await home(); else throw new Error('Not found.'); if (mark !== revision) return;
  }
  catch (e) { showError(e.message); }
}
route();
setInterval(refresh, 500);
window.addEventListener('online', refresh);
window.addEventListener('focus', refresh);
window.addEventListener('pageshow', refresh);
window.addEventListener('popstate', route);
