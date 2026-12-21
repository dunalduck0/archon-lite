(() => {
  const key = 'archon-theme';
  const choices = ['system', 'light', 'dark'];
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = 'system';
  const normalize = value => choices.includes(value) ? value : 'system';
  function read() { try { return normalize(window.localStorage.getItem(key)); } catch { return 'system'; } }
  function controls() {
    for (const button of document.querySelectorAll('[data-theme-choice]')) {
      const selected = button.getAttribute('data-theme-choice') === preference;
      button.setAttribute('aria-pressed', String(selected));
    }
  }
  function apply(value) {
    preference = normalize(value);
    root.setAttribute('data-theme', preference === 'system' ? (media.matches ? 'dark' : 'light') : preference);
    root.setAttribute('data-theme-preference', preference);
    controls();
  }
  function set(value) {
    const selected = normalize(value);
    apply(selected);
    try { window.localStorage.setItem(key, selected); } catch {}
  }
  apply(read());
  window.ArchonTheme = { preference: () => preference, set };
  if (media.addEventListener) media.addEventListener('change', () => apply(preference));
  else if (media.addListener) media.addListener(() => apply(preference));
  window.addEventListener('storage', event => {
    if (event.key === key) apply(event.newValue);
    else if (event.key === null) apply('system');
  });
  document.addEventListener('click', event => {
    const button = event.target?.closest?.('[data-theme-choice]');
    if (button) set(button.getAttribute('data-theme-choice'));
  });
  document.addEventListener('DOMContentLoaded', controls);
})();
