'use strict';

(() => {
  const root = document.documentElement;
  const key = 'archon-lite.theme';
  const preference = value => value === 'light' || value === 'dark' ? value : 'system';
  function read() {
    try { return preference(localStorage.getItem(key)); }
    catch { return 'system'; }
  }
  // This parser-blocking entry runs after the stylesheet and before the body.
  // CSS follows the media query directly whenever the selected mode is System.
  let selected = read();
  root.dataset.theme = selected;

  document.addEventListener('DOMContentLoaded', () => {
    const theme = document.getElementById('theme');
    const rail = document.getElementById('session-rail');
    const toggle = document.getElementById('rail-toggle');
    const phone = matchMedia('(max-width: 700px)');
    function apply(value) {
      selected = value;
      theme.value = selected;
      root.dataset.theme = selected;
    }
    apply(selected);
    theme.addEventListener('change', () => {
      const value = preference(theme.value);
      try {
        localStorage.setItem(key, value);
        apply(value);
      } catch {
        apply('system');
      }
    });
    addEventListener('storage', event => {
      if (event.key !== key && event.key !== null) return;
      try {
        if (event.storageArea === localStorage) apply(read());
      } catch {
        apply('system');
      }
    });

    function showRail(expanded) {
      if (!expanded && rail.contains(document.activeElement)) toggle.focus();
      rail.hidden = !expanded;
      toggle.setAttribute('aria-expanded', String(expanded));
    }
    showRail(!phone.matches);
    root.dataset.railReady = '';
    phone.addEventListener('change', event => showRail(!event.matches));
    toggle.addEventListener('click', () => showRail(rail.hidden));
    rail.addEventListener('keydown', event => {
      if (event.key === 'Escape') showRail(false);
    });
  }, { once: true });
})();
