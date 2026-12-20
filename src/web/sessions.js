const field = id => document.getElementById(id);
const status = field('status');
const id = /^\/sessions\/([A-Za-z0-9_-]{24})$/.exec(location.pathname)?.[1];
const api = '/api/sessions';
const selected = `${api}/${id}`;
const controls = [...document.querySelectorAll('button')];
let busy = false;
class SessionFailure extends Error {}

async function call(path, body, timeout = 5_000) {
  const response = await fetch(path, {
    ...(body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(timeout),
  });
  if (response.status === 401) {
    location.reload();
    throw new SessionFailure('Sign-in required.');
  }
  if (!response.ok) {
    const code = (await response.json()).error?.code;
    throw new SessionFailure({
      busy: 'Another turn is pending.',
      wrong_claimant: 'Claim this session before sending.',
      model_unavailable: 'No model is available for this author. Nothing was sent.',
      forbidden: 'This session or workspace is not accessible.',
      invalid_request: path.endsWith('/turn') ? 'Use a nonblank message within the request limit.' :
        'Use a nonblank title of at most 120 characters.',
    }[code] ?? 'Sessions are unavailable.');
  }
  return response.json();
}

function renderSession(session) {
  field('title').textContent = session.title;
  field('name').value = session.title;
  field('claimant').textContent = session.claimant;
  field('link').value = `${location.origin}/sessions/${id}`;
  field('history-only').hidden = !session.historyOnly;
  const messages = field('messages');
  messages.replaceChildren();
  function append(label, text) {
    const row = document.createElement('li');
    const pre = document.createElement('pre');
    row.textContent = label;
    pre.textContent = text;
    row.append(pre);
    messages.append(row);
  }
  for (const turn of session.turns) {
    append(turn.author + (turn.legacy ? ' (imported)' : ''), turn.prompt);
    if (turn.status === 'complete') append('Assistant', turn.reply);
    if (turn.status === 'pending') append('Status', 'Pending.');
    if (turn.status === 'failed') append('Status', {
      interrupted: 'Interrupted. Outcome unknown.', timeout: 'Timed out. Outcome unknown.',
      model_unavailable: 'No model is available for this author.',
    }[turn.failure] ?? 'Reply unavailable.');
  }
  field('selected').hidden = false;
}

async function refreshSelected() {
  let session = await call(selected);
  renderSession(session);
  const until = performance.now() + 65_000;
  while (session.turns.some(turn => turn.status === 'pending')) {
    if (performance.now() >= until) return 'A turn is still pending. Reload to check again.';
    await new Promise(resolve => setTimeout(resolve, 400));
    session = await call(selected);
    renderSession(session);
  }
}

async function refresh() {
  const list = await call(api);
  const rows = list.map(({ id, title }) => {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = `/sessions/${id}`;
    link.textContent = title;
    row.append(link);
    return row;
  });
  field('sessions').replaceChildren(...rows);
  if (id) return refreshSelected();
}

async function run(action) {
  if (busy) return;
  busy = true;
  controls.forEach(control => { control.disabled = true; });
  try {
    status.textContent = (await action()) ?? 'Ready';
  } catch (error) {
    status.textContent = error instanceof SessionFailure ? error.message : 'Sessions are unavailable.';
  } finally {
    busy = false;
    controls.forEach(control => { control.disabled = false; });
  }
}

field('create').addEventListener('click', () => run(async () => {
  const session = await call(api, {});
  location.assign(`/sessions/${session.id}`);
}));
field('rename').addEventListener('submit', event => {
  event.preventDefault();
  const title = field('name').value;
  void run(async () => { await call(`${selected}/rename`, { title }); await refresh(); });
});
field('claim').addEventListener('click', () => run(async () => {
  await call(`${selected}/claim`, {});
  await refresh();
}));
field('send').addEventListener('submit', event => {
  event.preventDefault();
  void run(async () => {
    const prompt = field('prompt').value;
    status.textContent = 'Waiting for the turn…';
    try {
      await call(`${selected}/turn`, { prompt }, 69_000);
      field('prompt').value = '';
    } catch (error) {
      if (error instanceof SessionFailure) throw error;
      await refreshSelected();
      return 'Send outcome not confirmed. Check saved history before sending again.';
    }
    return refreshSelected();
  });
});
field('copy').addEventListener('click', () => run(async () => {
  try {
    await navigator.clipboard.writeText(field('link').value);
    return 'Link copied.';
  } catch {
    field('link').select();
    return 'Select and copy the session link.';
  }
}));
field('logout').addEventListener('click', () => run(async () => {
  await call('/api/logout', {});
  location.reload();
}));
void run(refresh);
