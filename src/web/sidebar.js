const $ = selector => document.querySelector(selector);
const compact = matchMedia('(max-width: 700px)');

function collapse(closed) {
  if (!$('#toggle')) return;
  document.body.classList.toggle('collapsed', closed);
  $('#toggle').setAttribute('aria-expanded', String(!closed));
}

export function sidebar(user) {
  $('#toggle').hidden = !user;
  $('#toggle').onclick = () => collapse(!document.body.classList.contains('collapsed'));
  compact.onchange = () => collapse(!!user && compact.matches);
  collapse(!!user && compact.matches);
  $('#theme').value = document.documentElement.dataset.theme;
  $('#theme').onchange = () => {
    document.documentElement.dataset.theme = localStorage.theme = $('#theme').value;
  };
  $('#profile').open = false;
  $('#profile .avatar').textContent = user ?? '';
  $('#identity').textContent = user ? `Signed in as ${user}` : '';
  $('#logout').hidden = user === 'live';
  if (user) $('#logout').before($('#appearance'));
  else $('#login').before($('#appearance'));
}

export async function signOut() {
  const response = await fetch('/logout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  if (!response.ok) throw Error('Sign-out not confirmed');
  localStorage.signedOut = crypto.randomUUID();
}
