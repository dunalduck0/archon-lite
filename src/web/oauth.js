const field = id => document.getElementById(id);
let timer;
let revision = 0;
let accessAttempt;
const accessButton = field('copilot-access');
const detail = /^\/sessions\/([A-Za-z0-9_-]{24})$/.exec(location.pathname);
const post = { method: 'POST' };
const messages = {
  denied: 'Not admitted.',
  expired: 'Sign-in expired. Start again.',
  idle: 'No active sign-in.',
  identity_unavailable: 'GitHub sign-in is unavailable. Try again.',
  sign_in_limit: 'Sign-in limit reached. Try again later.',
  storage_unavailable: 'Workspace storage is unavailable. Try again.',
};

async function request(path, options) {
  const response = await fetch(path, { ...options, redirect: 'error', cache: 'no-store' });
  return { status: response.status, body: await response.json() };
}

function message(value) {
  field('status').textContent = value;
}

function pending(active) {
  field('device').hidden = !active;
  if (!active) field('code').textContent = '';
  field('start').disabled = active;
  field('recover').disabled = active;
}

async function load() {
  const generation = revision;
  const response = await request(detail ? `/api/sessions/${detail[1]}` : '/api/sessions');
  if (revision !== generation) return;
  if (response.status === 401) {
    field('sign-in').hidden = false;
    return;
  }
  if (response.status !== 200) {
    field('sign-in').hidden = false;
    message(messages[response.body.error?.code] ?? 'Workspace unavailable.');
    return;
  }
  const { viewer, data } = response.body;
  field('sign-in').hidden = true;
  field('workspace').hidden = false;
  field('viewer').textContent = `Signed in as ${viewer}`;
  if (detail) {
    field('title').textContent = data.title;
    field('back').hidden = false;
    for (const turn of data.turns) {
      const item = document.createElement('li');
      item.textContent = `${turn.author}: ${turn.prompt}\n${turn.reply ?? ''}`;
      field('turns').append(item);
    }
    accessButton.hidden = false;
  } else {
    for (const session of data) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `/sessions/${session.id}`;
      link.textContent = session.title;
      item.append(link);
      field('sessions').append(item);
    }
  }
}

function leave() {
  ++revision;
  clearTimeout(timer);
  accessButton.hidden = true;
  accessAttempt?.abort();
}

accessButton.addEventListener('click', async () => {
  if (!detail || accessButton.hidden || accessButton.disabled || accessAttempt) return;
  const generation = ++revision;
  const controller = new AbortController();
  accessAttempt = controller;
  accessButton.disabled = true;
  message('Testing Copilot access…');
  try {
    const result = await request(`/api/sessions/${detail[1]}/copilot-access`, { ...post, signal: controller.signal });
    if (revision !== generation) return;
    const code = result.body.error?.code;
    if (result.status === 200 && result.body.status === 'completed') {
      message('Copilot access confirmed.');
    } else if (result.status === 401 || code === 'access_denied') {
      accessButton.hidden = true;
      message('Copilot access denied. Reload to check your sign-in and Session access.');
    } else if (code === 'access_busy') {
      message('A Copilot access test is already in progress.');
    } else {
      message('Copilot access is unavailable or could not be confirmed.');
    }
    accessButton.disabled = false;
  } catch {
    if (revision === generation) message('Could not confirm Copilot access. Reload before trying again.');
  } finally {
    accessAttempt = undefined;
  }
});

async function attempt(path, options, generation) {
  try {
    const { body } = await request(path, options);
    if (revision !== generation) return;
    if (body.status === 'signed_in') return location.replace(detail ? location.pathname : '/');
    if (body.status === 'pending') {
      field('code').textContent = body.code;
      pending(true);
      message('Waiting for GitHub authorization.');
      timer = setTimeout(() => void attempt('/auth/device/status', undefined, generation), 1500);
    } else {
      pending(false);
      message(messages[body.error?.code ?? body.status] ?? 'Sign-in did not finish.');
      if (body.status && body.status !== 'idle') await request('/auth/device/cancel', post);
    }
  } catch {
    if (revision !== generation) return;
    pending(false);
    message('Could not confirm sign-in. Reload before trying again.');
  }
}

for (const [id, action] of [['start', 'start'], ['recover', 'recover']]) {
  field(id).addEventListener('click', () => {
    field('start').disabled = true;
    field('recover').disabled = true;
    message('');
    void attempt(`/auth/device/${action}`, post, ++revision);
  });
}
field('cancel').addEventListener('click', async () => {
  clearTimeout(timer);
  ++revision;
  try {
    if ((await request('/auth/device/cancel', post)).status !== 200) throw new Error();
    pending(false);
    message('Sign-in cancelled.');
  } catch {
    message('Could not confirm cancellation.');
  }
});
field('logout').addEventListener('click', async () => {
  leave();
  try {
    const result = await request('/api/logout', post);
    if (result.status !== 200) throw new Error();
    location.replace('/login');
  } catch {
    field('workspace').hidden = true;
    message('Could not confirm sign-out. Reload and try again.');
  }
});
addEventListener('pagehide', leave);
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void load().catch(() => message('Workspace unavailable. Reload to try again.'));
