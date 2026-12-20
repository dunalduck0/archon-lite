const field = id => document.getElementById(id);
const status = field('status');
const readStatus = field('read-status');
const id = /^\/sessions\/([A-Za-z0-9_-]{24})$/.exec(location.pathname)?.[1];
const api = '/api/sessions';
const selected = `${api}/${id}`;
let busy = false;
let unconfirmed;
let list = [];
let detail;
let invalidateDelivery;
let readUntil = 0;
let nextRead = 0;
let timer;
let reading = false;
let wantList = true;
let wantDetail = !!id;
let preferDetail = false;
const runLabels = {
  queued: 'Queued.', running: 'Running.', stopping: 'Stopping; waiting for retirement.',
  stopped: 'Stopped.', interrupted: 'Interrupted.', failed: 'Reply unavailable.',
};
class SessionFailure extends Error {
  constructor(code, path) {
    const artifact = path.startsWith('/api/artifacts/');
    super({
      wrong_claimant: 'Claim this session before sending.',
      model_unavailable: 'No model is available for this author. Nothing was sent.',
      forbidden: 'This session or workspace is not accessible.',
      not_found: artifact ? 'This session artifact is not available.' : 'This run is not available to you.',
      not_stoppable: 'This run can no longer be stopped.',
      not_resumable: 'This run cannot be resumed.',
      queue_full: 'The queue is full. Nothing was sent.',
      execution_blocked: 'Execution is blocked pending verified retirement.',
      request_conflict: 'This request ID was already used with different text.',
      note_text_refused: 'Note text refused.',
      note_limit: 'This workspace already has 1,000 notes.',
      revision_limit: 'This note already has 50 revisions.',
      note_conflict: 'This note submission conflicts with saved text.',
      artifact_text_refused: 'Artifact text refused.',
      artifact_limit: 'The session or workspace artifact limit has been reached.',
      artifact_conflict: 'This artifact key was already used with a different submission.',
      invalid_request: path.endsWith('/turn') ? 'Use a nonblank message within the request limit.' :
        path.startsWith('/api/notes/') ? 'Use a title of 5–120, a body of 1–4,096 and a search term of 1–120 characters.' :
          artifact && path.endsWith('/create') ? 'Use nonblank plain text: up to 120 UTF-8 bytes for the title and 8,192 for the body.' :
            'The requested change was not valid.',
    }[code] ?? (artifact ? 'Artifacts are unavailable.' : path.startsWith('/api/notes/') ? 'Notes are unavailable.' : 'Sessions are unavailable.'));
    this.code = code;
  }
}

async function call(path, body) {
  const response = await fetch(path, {
    ...(body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 401) {
    location.reload();
    throw new SessionFailure('unauthorized', path);
  }
  const json = await response.json();
  if (!response.ok) throw new SessionFailure(json.error?.code, path);
  if (path.endsWith('/turn') && body && (response.status !== 202 || typeof json.runId !== 'string')) {
    throw new Error('Unconfirmed acknowledgement');
  }
  return json;
}

function summary({ waiting, active, blocked }) {
  return `${waiting} queued${active ? ` · ${active}` : ''}${blocked ? ' · execution blocked' : ''}`;
}

function renderList() {
  const rows = list.map(({ id, title, queue }) => {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = `/sessions/${id}`;
    link.textContent = title;
    const indicator = document.createElement('span');
    indicator.textContent = ` — ${summary(detail?.id === id ? detail.queue : queue)}`;
    row.append(link, indicator);
    return row;
  });
  field('sessions').replaceChildren(...rows);
}

function renderSession(session) {
  if (!detail) sessionArtifacts(session.viewer);
  if (session.title !== detail?.title) field('name').value = session.title;
  field('title').textContent = session.title;
  field('claimant').textContent = session.claimant;
  field('link').value = `${location.origin}/sessions/${id}`;
  field('queue').textContent = summary(session.queue);
  field('history-only').hidden = !session.historyOnly;
  if (JSON.stringify(session) !== JSON.stringify(detail)) {
    const messages = field('messages');
    messages.replaceChildren();
    const successors = new Set(session.turns.map(turn => turn.run?.predecessorId));
    function append(label, text) {
      const row = document.createElement('li');
      const pre = document.createElement('pre');
      row.textContent = label;
      pre.textContent = text;
      row.append(pre);
      messages.append(row);
      return row;
    }
    for (const turn of session.turns) {
      const { run } = turn;
      const row = append(turn.author + (turn.legacy ? ' (imported)' : ''), turn.prompt);
      if (turn.status === 'complete') append('Assistant', turn.reply);
      else {
        const failure = {
          interrupted: 'Interrupted.', timeout: 'Timed out.',
          model_unavailable: 'No model is available for this author.',
        }[turn.failure];
        const terminal = run?.state === 'failed' || run?.state === 'interrupted';
        const outcome = (terminal ? failure : runLabels[run?.state]) || failure || 'Reply unavailable.';
        const uncertain = run?.unknownSend || turn.historicalDisposition === 'interrupted_unknown';
        const text = document.createElement('p');
        text.textContent = outcome + (uncertain ? ' Outcome unknown.' : '');
        row.append(text);
      }
      if (!run || turn.author !== session.viewer) continue;
      const stoppable = run.state === 'queued' || run.state === 'running';
      const resumable = !session.queue.blocked && !successors.has(run.runId) &&
        (run.state === 'stopped' || run.state === 'interrupted');
      if (!stoppable && !resumable) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = stoppable ? 'Stop' : 'Resume';
      button.addEventListener('click', () => {
        if (busy) return;
        if (resumable && !window.confirm('Send the same input as a fresh attempt? Prior context is lost.' +
          (run.unknownSend ? ' The prior request may have reached the service.' : ''))) return;
        void mutate(async () => {
          await call(`${selected}/runs/${run.runId}/${stoppable ? 'stop' : 'resume'}`, stoppable ? {} : { confirmed: true });
        });
      });
      row.append(button);
    }
  }
  detail = session;
  field('selected').hidden = false;
  if (!invalidateDelivery && session.deliveryStatus === true) invalidateDelivery = sessionDelivery();
  renderList();
}

function sessionDelivery() {
  const section = document.createElement('section');
  section.id = 'delivery-status';
  const heading = document.createElement('h3');
  heading.textContent = 'Synthetic PR status — fixture only';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.textContent = 'Refresh status';
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  const outcome = document.createElement('p');
  outcome.setAttribute('role', 'status');
  const lifetime = document.createElement('p');
  lifetime.textContent = 'Simulated receipts are in memory only. Earlier receipts cannot be recovered after an app restart.';
  const rows = document.createElement('ul');
  section.append(heading, lifetime, refresh, notice, outcome, rows);
  field('selected').append(section);
  const unavailable = 'Synthetic PR status unavailable';
  let active;

  function invalidate() {
    if (active && outcome.textContent === 'Confirming simulated delivery…') unknown();
    active?.abort();
    active = undefined;
    rows.replaceChildren();
    notice.textContent = unavailable;
    refresh.disabled = false;
  }

  const receiptMessage = 'Simulated delivery recorded — no actual PR updated.';
  function receiptText({ head, message }) {
    return `${message} Recorded head: ${head}.`;
  }
  function unknown() {
    outcome.textContent = 'Simulated delivery outcome unknown. Refresh status before confirming again.';
  }
  async function request(path, task, body) {
    return fetch(`${selected}/${path}`, {
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      redirect: 'error', signal: AbortSignal.any([task.signal, AbortSignal.timeout(5_000)]),
    });
  }
  function begin() {
    rows.replaceChildren();
    refresh.disabled = true;
    return active = new AbortController();
  }
  function end(task) {
    if (active === task) {
      active = undefined;
      refresh.disabled = false;
    }
  }
  async function confirm(rowId, head, reference, button) {
    if (active || !rows.contains(button) ||
        !window.confirm(`Simulate delivery for Session ${id}, row ${rowId}, head ${head}? No actual PR updated.`)) return;
    const task = begin();
    outcome.textContent = 'Confirming simulated delivery…';
    try {
      const response = await request('delivery-simulation', task, { rowId, head, reference });
      const result = await response.json();
      if (active !== task) return;
      if (response.status === 200 && result.sessionId === id && result.rowId === rowId &&
          result.head === head && result.message === receiptMessage) {
        outcome.textContent = receiptText(result);
      } else if (!response.ok && ['delivery_refused', 'delivery_unavailable', 'storage_unavailable',
        'unauthorized', 'forbidden', 'invalid_request'].includes(result.error?.code)) {
        outcome.textContent = 'Simulated delivery refused. Refresh status before confirming again.';
      } else unknown();
    } catch {
      if (active === task) unknown();
    } finally {
      end(task);
    }
  }

  async function read() {
    if (active) return;
    const task = begin();
    notice.textContent = 'Reading synthetic PR status…';
    try {
      const response = await request('delivery-status', task);
      if (!response.ok) throw new Error(unavailable);
      const snapshot = await response.json();
      if (active !== task) return;
      rows.replaceChildren(...snapshot.rows.map(({ id: rowId, state, checks, evidence, reference, receipt }) => {
        const row = document.createElement('li');
        const tagged = (label, tag) => `${label}: ${tag.state}${tag.head ? ` (${tag.head})` : ''}`;
        row.textContent = [`${rowId} — ${state}`, ...checks.map(check => tagged(check.name, check))].join(' · ');
        if (evidence) {
          const proof = document.createElement('p');
          proof.textContent = [`Current head: ${evidence.head}`, `Owner: ${evidence.owner}`,
            evidence.approval ? tagged('Approval', evidence.approval) : 'Approval: unavailable',
            evidence.threads ? tagged('Threads', evidence.threads) : 'Threads: unavailable'].join(' · ');
          row.append(proof);
        }
        if (receipt) {
          const recorded = document.createElement('p');
          recorded.textContent = receiptText(receipt);
          row.append(recorded);
        } else if (evidence && reference) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'Simulate delivery';
          button.addEventListener('click', () => void confirm(rowId, evidence.head, reference, button));
          row.append(button);
        }
        return row;
      }));
      outcome.textContent = '';
      notice.textContent = snapshot.rows.length ? '' : 'No synthetic PR status for this Session.';
    } catch {
      if (active === task) notice.textContent = unavailable;
    } finally {
      end(task);
    }
  }

  refresh.addEventListener('click', read);
  window.addEventListener('pagehide', invalidate);
  void read();
  return invalidate;
}

function schedule() {
  if (reading || timer !== undefined) return;
  const now = performance.now();
  const due = Math.max(now, nextRead);
  if (!wantList && !wantDetail && due >= readUntil) {
    readStatus.textContent = 'Automatic refresh ended. Use Refresh to check saved status.';
    return;
  }
  timer = setTimeout(async () => {
    timer = undefined;
    // A suspended/background tab can wake after the scheduled poll expired.
    if (!wantList && !wantDetail && performance.now() >= readUntil) return schedule();
    const readDetail = wantDetail || (!wantList && !!id && preferDetail);
    if (readDetail) wantDetail = false;
    else wantList = false;
    preferDetail = !readDetail;
    reading = true;
    nextRead = performance.now() + 1_000;
    try {
      if (readDetail) renderSession(await call(selected));
      else {
        list = await call(api);
        renderList();
        field('create').disabled = false;
      }
      readStatus.textContent = '';
      if (status.textContent === 'Loading sessions…' && (!id || detail)) status.textContent = 'Ready';
    } catch (error) {
      if (readDetail) invalidateDelivery?.();
      readStatus.textContent = error instanceof SessionFailure ? error.message : 'Read unavailable. Use Refresh to check saved status.';
      return;
    } finally {
      reading = false;
      if (wantList || wantDetail) schedule();
    }
    schedule();
  }, Math.ceil(due - now));
}

function refresh() {
  readUntil = performance.now() + 65_000;
  wantList = true;
  wantDetail = !!id;
  schedule();
}

async function mutate(action, readAfter = true) {
  if (busy) return;
  busy = true;
  try {
    status.textContent = (await action()) ?? 'Ready';
  } catch (error) {
    status.textContent = error instanceof SessionFailure ? error.message : 'Change not confirmed. Check saved status.';
  } finally {
    busy = false;
    if (readAfter) refresh();
  }
}

function send(request) {
  return mutate(async () => {
    try {
      await call(`${selected}/turn`, request);
      unconfirmed = undefined;
      if (field('prompt').value === request.prompt) field('prompt').value = '';
    } catch (error) {
      if (error instanceof SessionFailure && error.code && error.code !== 'storage_unavailable') {
        unconfirmed = undefined;
        throw error;
      }
      unconfirmed = request;
      field('prompt').value = request.prompt;
    } finally {
      field('unconfirmed').hidden = !unconfirmed;
      field('resend').hidden = !unconfirmed;
      field('prompt').readOnly = !!unconfirmed;
      field('send-message').disabled = !!unconfirmed;
    }
  });
}

field('refresh').addEventListener('click', refresh);
field('create').addEventListener('click', () => mutate(async () => {
  const session = await call(api, {});
  location.assign(`/sessions/${session.id}`);
}, false));
field('rename').addEventListener('submit', event => {
  event.preventDefault();
  const title = field('name').value;
  void mutate(async () => { await call(`${selected}/rename`, { title }); });
});
field('claim').addEventListener('click', () => mutate(async () => { await call(`${selected}/claim`, {}); }));
field('send').addEventListener('submit', event => {
  event.preventDefault();
  if (!unconfirmed) void send({ requestId: crypto.randomUUID(), prompt: field('prompt').value });
});
field('resend').addEventListener('click', () => { if (unconfirmed) void send(unconfirmed); });
field('copy').addEventListener('click', () => mutate(async () => {
  try {
    await navigator.clipboard.writeText(field('link').value);
    return 'Link copied.';
  } catch {
    field('link').select();
    return 'Select and copy the session link.';
  }
}, false));
field('logout').addEventListener('click', () => mutate(async () => {
  await call('/api/logout', {});
  location.reload();
}, false));
refresh();

function workspaceNotes() {
  const callNote = (action, body) => call(`/api/notes/${action}`, body);
  const controls = field('note-controls');
  const notice = field('note-status');
  const title = field('new-note-title');
  const body = field('new-note-body');
  const history = field('note-history');
  let filter = {};
  let nextNote = null;
  let nextRevision = null;
  let current;
  let pendingCreate;

  async function run(action) {
    if (controls.disabled) return;
    controls.disabled = true;
    notice.textContent = '';
    try {
      await action();
    } catch (error) {
      notice.textContent = error instanceof SessionFailure ? error.message : 'Notes are unavailable.';
    } finally {
      controls.disabled = false;
    }
  }

  const attribution = ({ revision, actor, savedAt }) => `Revision ${revision} · ${actor} · ${savedAt}`;
  const line = (name, text) => {
    const element = document.createElement(name);
    element.textContent = text;
    return element;
  };
  async function list(before = null) {
    const response = await callNote('list', { ...filter, before });
    const items = field('note-list');
    if (before === null) items.replaceChildren();
    for (const note of response.items) {
      const item = document.createElement('li');
      const button = line('button', note.title);
      button.type = 'button';
      button.addEventListener('click', () => run(() => read(note.id)));
      item.append(button, line('span', ` — ${note.creator}`));
      items.append(item);
    }
    nextNote = response.next;
    field('note-more').hidden = nextNote === null;
    field('note-empty').hidden = items.children.length !== 0;
  }

  function closeEditor() {
    field('note-edit').hidden = true;
    field('revision-title').value = '';
    field('revision-body').value = '';
  }

  async function read(id) {
    current = undefined;
    field('note-detail').hidden = true;
    closeEditor();
    history.replaceChildren();
    field('note-more-history').hidden = true;
    const note = await callNote('read', { id });
    current = note;
    field('note-title').textContent = note.title;
    field('note-body').textContent = note.body;
    field('note-attribution').textContent = attribution(note);
    field('note-open-edit').hidden = !note.canEdit;
    field('note-detail').hidden = false;
  }

  async function revisions(before = null) {
    if (!current) return;
    const result = await callNote('history', { id: current.id, before });
    if (before === null) history.replaceChildren();
    for (const revision of result.items) {
      const item = document.createElement('li');
      item.append(line('strong', revision.title), line('p', attribution(revision)), line('pre', revision.body));
      history.append(item);
    }
    nextRevision = result.next;
    field('note-more-history').hidden = nextRevision === null;
  }

  function retain(request) {
    pendingCreate = request;
    title.value = request?.title ?? '';
    body.value = request?.body ?? '';
    title.readOnly = body.readOnly = field('note-save').disabled = !!request;
    field('note-resend').hidden = field('note-discard').hidden = !request;
  }

  const uncertain = error => !(error instanceof SessionFailure) || !error.code || error.code === 'storage_unavailable';
  async function save(request) {
    try {
      const receipt = await callNote('create', request);
      if (!Number.isInteger(receipt.id) || receipt.revision !== 1) throw new Error('Unconfirmed note');
    } catch (error) {
      if (!uncertain(error)) {
        if (pendingCreate) retain(undefined);
        throw error;
      }
      retain(request);
      notice.textContent = 'Note save not confirmed. Check saved notes or explicitly resend the original submission.';
      return;
    }
    retain(undefined);
    await list().catch(() => {});
    notice.textContent = 'Note saved.';
  }

  async function saveRevision() {
    const { id, revision } = current;
    try {
      const receipt = await callNote('edit', {
        id, prior: revision, title: field('revision-title').value, body: field('revision-body').value,
      });
      if (receipt.id !== id || receipt.revision !== revision + 1) throw new Error('Unconfirmed revision');
    } catch (error) {
      const stale = error instanceof SessionFailure && error.code === 'note_conflict';
      if (!stale && !uncertain(error)) throw error;
      const refreshed = await read(id).then(() => true, () => false);
      notice.textContent = (stale ? 'Note changed; review' : 'Revision not confirmed; review') +
        (refreshed ? ' the saved revision before editing again.' : ' the note by opening it again before editing.');
      return;
    }
    await read(id).catch(() => {});
    await list().catch(() => {});
    notice.textContent = 'Revision saved.';
  }

  function submit(id, action) {
    field(id).addEventListener('submit', event => {
      event.preventDefault();
      void run(action);
    });
  }
  const click = (id, action) => field(id).addEventListener('click', () => void run(action));
  submit('note-filter', async () => {
    filter = { creator: field('note-creator').value || null, query: field('note-query').value.trim() || null };
    field('note-list').replaceChildren();
    nextNote = null;
    field('note-more').hidden = true;
    field('note-empty').hidden = true;
    await list();
  });
  submit('note-create', async () => {
    if (!pendingCreate) await save({ requestId: crypto.randomUUID(), title: title.value, body: body.value });
  });
  submit('note-edit', async () => { if (current?.canEdit) await saveRevision(); });
  click('note-more', () => list(nextNote));
  click('note-more-history', () => revisions(nextRevision));
  click('note-read-history', () => revisions());
  click('note-reload', () => read(current.id));
  click('note-open-edit', () => {
    if (!current?.canEdit) return;
    field('revision-title').value = current.title;
    field('revision-body').value = current.body;
    field('note-edit').hidden = false;
  });
  click('note-cancel', closeEditor);
  click('note-resend', () => pendingCreate && save(pendingCreate));
  click('note-discard', () => retain(undefined));
  field('notes').hidden = false;
  void run(() => list());
}

if (location.pathname === '/') workspaceNotes();

function sessionArtifacts(viewer) {
  const request = (action, fields = {}) => call(`/api/artifacts/${action}`, { sessionId: id, ...fields });
  const controls = field('artifact-controls');
  const notice = field('artifact-status');
  const title = field('new-artifact-title');
  const body = field('new-artifact-body');
  const rows = field('artifact-list');
  const preview = field('artifact-detail');
  let pending;
  let next;

  async function run(action) {
    if (controls.disabled) return;
    controls.disabled = true;
    notice.textContent = '';
    try {
      await action();
    } catch (error) {
      notice.textContent = error instanceof SessionFailure ? error.message : 'Artifacts are unavailable.';
    } finally {
      controls.disabled = false;
    }
  }
  const click = (name, action) => field(name).addEventListener('click', () => void run(action));

  async function read(artifactId) {
    preview.hidden = true;
    const result = await request('detail', { id: artifactId });
    field('artifact-title').textContent = result.title;
    field('artifact-attribution').textContent = `Saved by ${result.author}`;
    field('artifact-body').textContent = result.body;
    preview.hidden = false;
  }

  async function list(before) {
    const page = await request('list', before ? { before } : {});
    if (!before) rows.replaceChildren();
    for (const item of page.items) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = item.title;
      button.addEventListener('click', () => void run(() => read(item.id)));
      row.append(button, ` — ${item.author}`);
      rows.append(row);
    }
    next = page.next;
    field('artifact-more').hidden = !next;
  }

  function retain(submission) {
    pending = submission;
    title.value = submission?.title ?? '';
    body.value = submission?.body ?? '';
    title.readOnly = body.readOnly = field('artifact-save').disabled = !!submission;
    field('artifact-resend').hidden = field('artifact-discard').hidden = !submission;
  }

  async function save(submission) {
    try {
      const receipt = await request('create', submission);
      if (typeof receipt.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receipt.id) ||
          receipt.sessionId !== id || receipt.author !== viewer || receipt.title !== submission.title) {
        throw new Error('Unconfirmed artifact');
      }
    } catch (error) {
      if (error instanceof SessionFailure && error.code && error.code !== 'storage_unavailable') {
        if (pending) retain(undefined);
        throw error;
      }
      retain(submission);
      notice.textContent = 'Artifact save not confirmed. Check saved artifacts, resend the same submission, or discard the resend option.';
      return;
    }
    retain(undefined);
    await list().catch(() => {});
    notice.textContent = 'Artifact saved.';
  }

  field('artifact-create').addEventListener('submit', event => {
    event.preventDefault();
    if (!pending) void run(() => save({ requestId: crypto.randomUUID(), title: title.value, body: body.value }));
  });
  click('artifact-refresh', () => list());
  click('artifact-more', () => next && list(next));
  click('artifact-resend', () => pending && save(pending));
  click('artifact-discard', () => retain(undefined));
  void run(() => list());
}
