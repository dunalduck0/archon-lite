const form = document.querySelector('#login');
const input = document.querySelector('#secret');
const button = form.querySelector('button');
const status = document.querySelector('#login-status');

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  const secret = input.value;
  input.value = '';
  button.disabled = true;
  try {
    const result = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret }),
      signal: AbortSignal.timeout(5_000),
    });
    if (result.ok) return location.replace('/');
    status.textContent = 'Sign-in failed.';
  } catch {
    status.textContent = 'Sign-in is unavailable.';
  }
  button.disabled = false;
});
button.disabled = false;
