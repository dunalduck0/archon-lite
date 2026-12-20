const form = document.querySelector('#chat');
const prompt = document.querySelector('#prompt');
const send = document.querySelector('#send');
const status = document.querySelector('#status');
const messages = document.querySelector('#messages');
const failureText = new Map([
  ['timeout', 'The reply timed out.'],
  ['model_unavailable', 'Copilot is unavailable or cannot be safely restricted.'],
  ['model_failure', 'Copilot could not complete the reply.'],
]);

function render(snapshot) {
  messages.replaceChildren(...snapshot.messages.map(({ role, text }) => {
    const item = document.createElement('li');
    const label = document.createElement('strong');
    const message = document.createElement('pre');
    label.textContent = role === 'user' ? 'You' : 'Copilot';
    message.textContent = text;
    item.append(label, message);
    return item;
  }));
  const error = snapshot.error;
  status.textContent = snapshot.pending ? 'Waiting for a full reply…' :
    [failureText.get(error?.code), error?.contextLost ?
      'The model context was lost. Your next message will start fresh without replaying history.' : ''].filter(Boolean).join(' ') || 'Ready';
}

async function read() {
  const response = await fetch('/api/conversation', { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error('Conversation unavailable');
  return response.json();
}

async function restore(snapshot) {
  const deadline = performance.now() + 70_000;
  render(snapshot);
  while (snapshot.pending && performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
    snapshot = await read();
    render(snapshot);
  }
  if (snapshot.pending) throw new Error('Refresh expired');
  send.disabled = false;
}

function unavailable() {
  status.textContent = 'The conversation could not be refreshed. Reload to check its status; nothing will be resent.';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled || !prompt.value.trim()) return;
  const text = prompt.value;
  send.disabled = true;
  status.textContent = 'Waiting for a full reply…';
  try {
    const response = await fetch('/api/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: text }),
      signal: AbortSignal.timeout(65_000),
    });
    if (response.status === 400 || response.status === 415) {
      status.textContent = 'The message was not accepted.';
      send.disabled = false;
      return;
    }
    if (!response.ok && response.status !== 409) throw new Error('Submission unavailable');
    if (response.ok && prompt.value === text) prompt.value = '';
    const snapshot = await response.json();
    await restore(snapshot);
    if (response.status === 409 && !snapshot.pending) status.textContent = 'Another turn was already running. Please send again when ready.';
  } catch {
    unavailable();
  }
});

read().then(restore).catch(unavailable);
