// Blocking head script shared by the shell and protected file views.
function applyTheme() {
  const theme = ['light', 'dark'].includes(localStorage.theme) ? localStorage.theme : 'system';
  document.documentElement.dataset.theme = theme;
  const control = document.querySelector('#theme');
  if (control) control.value = theme;
}
applyTheme();
addEventListener('storage', event => {
  if (!event.key || event.key === 'theme') applyTheme();
});
