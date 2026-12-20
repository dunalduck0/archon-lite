const state = new URLSearchParams(location.search).get('state');
const status = document.getElementById('status');
const interval = Number(status.dataset.interval) * 1000;
async function poll() {
  try {
    const response = await fetch(`/auth/device/poll?state=${encodeURIComponent(state)}`);
    const data = await response.json();
    if (response.ok && data.account) { location.href = '/'; return; }
    if (!response.ok) { status.textContent = data.error; return; }
  } catch { status.textContent = 'GitHub sign-in is unavailable.'; return; }
  setTimeout(poll, interval);
}
setTimeout(poll, interval);
