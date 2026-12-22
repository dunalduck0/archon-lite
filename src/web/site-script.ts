/** Kept in the compiled Web module so the deployment needs no extra asset copying. */
export const siteScript = String.raw`(() => {
  const themeKey = 'archon-lite-theme';
  const copyKey = 'archon-lite-device-copy';
  const root = document.documentElement;
  const choices = () => document.querySelectorAll('[data-theme-choice]');
  function read(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function save(key, value) {
    try { window.localStorage.setItem(key, value); } catch { /* The current page still works. */ }
  }
  const nameMarker = /\|archon-lite-device-copy:(attempted|copied):([a-f0-9]{64})$/;
  function copyState(flow) {
    const markers = [];
    try { markers.push(window.localStorage.getItem(copyKey)); } catch {}
    try { markers.push(window.sessionStorage.getItem(copyKey)); } catch {}
    try { const match = nameMarker.exec(window.name); if (match?.[2] === flow) markers.push(match[1] + ':' + flow); } catch {}
    if (markers.includes('copied:' + flow)) return 'copied';
    if (markers.includes('attempted:' + flow)) return 'attempted';
    return null;
  }
  function recordCopy(state, flow) {
    const marker = state + ':' + flow;
    let stored = false;
    try { window.localStorage.setItem(copyKey, marker); stored = true; } catch {}
    try { window.sessionStorage.setItem(copyKey, marker); stored = true; } catch {}
    if (!stored) {
      try { window.name = window.name.replace(nameMarker, '') + '|archon-lite-device-copy:' + marker; } catch {}
    }
  }
  function mode(value) { return value === 'light' || value === 'dark' ? value : 'system'; }
  let currentTheme = mode(read(themeKey));
  function applyTheme(value) {
    const selected = mode(value);
    currentTheme = selected;
    root.setAttribute('data-theme', selected);
    for (const choice of choices()) choice.value = selected;
  }
  // Synchronous in the head, before CSS or the body: no wrong-theme paint on navigation.
  applyTheme(currentTheme);
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const syncSystem = () => { if (currentTheme === 'system') applyTheme('system'); };
  if (media?.addEventListener) media.addEventListener('change', syncSystem);
  window.addEventListener('storage', event => {
    if (event.key === themeKey || event.key === null) applyTheme(event.newValue);
  });

  function init() {
    for (const choice of choices()) {
      choice.value = currentTheme;
      choice.addEventListener('change', () => {
        applyTheme(choice.value);
        save(themeKey, choice.value);
      });
    }
    const code = document.querySelector('[data-device-code]');
    const copy = document.querySelector('[data-copy-code]');
    const open = document.querySelector('[data-open-github]');
    const status = document.querySelector('[data-copy-status]');
    if (!code || !copy || !open || !status) return;
    const flow = code.dataset.flow;
    const value = code.textContent.trim();
    if (!flow || !value) return;
    const previous = copyState(flow);
    let copied = previous === 'copied';
    const attempted = previous === 'attempted';
    let pending = null;
    function message(text) { status.textContent = text; }
    function record(state) { recordCopy(state, flow); }
    function select() {
      const selection = document.getSelection();
      const range = document.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      code.focus();
      message('Select the code and copy it manually (Ctrl+C or the browser menu).');
    }
    function write(manual = false) {
      if (copied && !manual) return Promise.resolve(true);
      if (!manual && copyState(flow) === 'copied') {
        copied = true;
        message('Code copied. Paste it on GitHub.');
        return Promise.resolve(true);
      }
      if (pending) return manual ? pending.then(success => { if (!success) select(); return success; }) : pending;
      if (!navigator.clipboard || !navigator.clipboard.writeText) {
        if (manual) select();
        else message('Select the code and copy it manually (Ctrl+C or the browser menu).');
        return Promise.resolve(false);
      }
      let operation;
      try { operation = navigator.clipboard.writeText(value); }
      catch (error) { operation = Promise.reject(error); }
      pending = Promise.resolve(operation).then(() => {
        copied = true;
        record('copied');
        message('Code copied. Paste it on GitHub.');
        return true;
      }, () => {
        if (manual) select();
        else message('Automatic copy was unavailable. Select the code and copy it manually.');
        return false;
      }).finally(() => { pending = null; });
      return pending;
    }
    if (copied) message('Code copied. Paste it on GitHub.');
    else if (!attempted) {
      record('attempted');
      write();
    } else message('Select the code and copy it manually, or use Open GitHub to retry copying.');
    open.addEventListener('click', () => {
      if (copied) return;
      if (pending) {
        pending.then(success => { if (!success) write(); });
      } else write();
    });
    copy.addEventListener('click', () => {
      write(true);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();`;
