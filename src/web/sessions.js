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
    super({
      wrong_claimant: 'Claim this session before sending.',
      model_unavailable: 'No model is available for this author. Nothing was sent.',
      forbidden: 'This session or workspace is not accessible.',
      not_found: 'This run is not available to you.',
      not_stoppable: 'This run can no longer be stopped.',
      not_resumable: 'This run cannot be resumed.',
      queue_full: 'The queue is full. Nothing was sent.',
      execution_blocked: 'Execution is blocked pending verified retirement.',
      request_conflict: 'This request ID was already used with different text.',
      invalid_request: path.endsWith('/turn') ? 'Use a nonblank message within the request limit.' :
        'The requested change was not valid.',
    }[code] ?? 'Sessions are unavailable.');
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
  renderList();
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
