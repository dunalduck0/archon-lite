const rail = document.querySelector('#rail');
const toggle = document.querySelector('#rail-toggle');
const narrow = window.matchMedia('(max-width: 760px)');
let manual = false;
function visible() { return document.body.dataset.rail ? document.body.dataset.rail === 'expanded' : !narrow.matches; }
function sync() {
  const open = visible();
  toggle.textContent = open ? 'Collapse navigation' : 'Expand navigation';
  toggle.setAttribute('aria-expanded', String(open));
}
if (rail && toggle) {
  toggle.addEventListener('click', () => { manual = true; document.body.dataset.rail = visible() ? 'collapsed' : 'expanded'; sync(); });
  if (narrow.addEventListener) narrow.addEventListener('change', () => { if (!manual) sync(); });
  else if (narrow.addListener) narrow.addListener(() => { if (!manual) sync(); });
  sync();
}
