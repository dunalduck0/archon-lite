import { sidebar, signOut } from './sidebar.js';

const [preview, code] = document.querySelectorAll('main button');
if (preview) {
  for (const button of [preview, code]) button.onclick = () => {
    document.querySelector('section').hidden = button === code;
    document.querySelector('pre').hidden = button === preview;
  };
}
function clear() {
  document.title = 'Signed out';
  document.body.replaceChildren();
}
async function verify() {
  try {
    const response = await fetch('/me');
    if (!response.ok || await response.json() !== document.body.dataset.author) return clear();
    setTimeout(verify, 650);
  } catch { clear(); }
}
if (document.body.dataset.author) {
  sidebar(document.body.dataset.author);
  document.querySelector('#logout').onclick = async function logout() {
    clear();
    try {
      await signOut();
      location.replace('/');
    } catch {
      const retry = document.createElement('button');
      retry.textContent = 'Sign-out not confirmed. Retry sign-out.';
      retry.onclick = logout;
      document.body.append(retry);
    }
  };
  window.addEventListener('pagehide', clear);
  window.addEventListener('storage', event => { if (event.key === 'signedOut') clear(); });
  verify();
} else if ((await fetch('/me')).ok) {
  location.reload();
}
