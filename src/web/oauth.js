const field = id => document.getElementById(id);
let timer;
let revision = 0;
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
  const response = await request(detail ? `/api/sessions/${detail[1]}` : '/api/sessions');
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
  try {
    const result = await request('/api/logout', post);
    if (result.status !== 200) throw new Error();
    location.replace('/login');
  } catch {
    field('workspace').hidden = true;
    message('Could not confirm sign-out. Reload and try again.');
  }
});
void load().catch(() => message('Workspace unavailable. Reload to try again.'));
