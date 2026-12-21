import { artifactUrl, renderArtifact } from './artifacts.js';

export const filePreviewPolicy = "default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; connect-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none'";
const node = (document, tag, text) => { const value = document.createElement(tag); if (text !== undefined) value.textContent = text; return value; };
const attribute = (value, key, data) => value.setAttribute(key, data);
const escape = value => value.replace(/[&<>"']/g, item => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[item]);
export const fileUrl = value => artifactUrl(value);
const allowed = new Set(['html', 'head', 'body', 'title', 'p', 'div', 'span', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'small', 'mark', 'sub', 'sup', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'pre', 'code', 'blockquote', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption', 'a']);
const drop = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript', 'form', 'button', 'input', 'select', 'textarea', 'img', 'video', 'audio', 'source', 'track', 'link', 'meta', 'base']);
const voids = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'base', 'embed', 'source', 'track']);
const tokens = /<!--[\s\S]*?-->|<![^>]*>|<\/?([A-Za-z][A-Za-z0-9:-]*)(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/g;
const href = input => {
  const match = input.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
  if (!match) return null;
  const value = (match[1] ?? match[2] ?? match[3]).replace(/&(?:amp|lt|gt|quot|apos|#0*39|#x0*27);/gi, item => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&#x27;': "'" })[item.toLowerCase()]);
  return fileUrl(value);
};
function html(value) {
  const output = []; const links = []; const seen = new Set(); const stack = [];
  let start = 0; let blocked = null;
  const text = value => { if (value && !blocked) output.push(escape(value)); };
  for (const match of value.matchAll(tokens)) {
    text(value.slice(start, match.index)); start = match.index + match[0].length;
    if (!match[1]) continue;
    const name = match[1].toLowerCase();
    const closing = match[0].startsWith('</');
    if (blocked) { if (closing && name === blocked) blocked = null; continue; }
    if (drop.has(name)) { if (!closing && !voids.has(name) && !match[0].endsWith('/>')) blocked = name; continue; }
    if (!allowed.has(name)) continue;
    if (closing) {
      const index = stack.lastIndexOf(name);
      if (index < 0) continue;
      while (stack.length > index) output.push(`</${stack.pop()}>`);
      continue;
    }
    if (name === 'a') {
      const destination = href(match[0]);
      if (destination) {
        if (!seen.has(destination)) { links.push(destination); seen.add(destination); }
        output.push(`<a href="${escape(destination)}" target="_blank" rel="noopener noreferrer">`);
        if (!match[0].endsWith('/>')) stack.push(name);
      }
      continue;
    }
    if (name === 'title' || name === 'head' || name === 'html' || name === 'body') continue;
    output.push(`<${name}>`);
    if (!voids.has(name) && !match[0].endsWith('/>')) stack.push(name);
  }
  text(value.slice(start));
  while (stack.length) output.push(`</${stack.pop()}>`);
  return { body: output.join(''), links };
}
export function filePreviewDocument(value) {
  const safe = html(String(value ?? ''));
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escape(filePreviewPolicy)}"><meta name="referrer" content="no-referrer"></head><body>${safe.body}</body></html>`;
}
export function fileLinks(value) { return html(String(value ?? '')).links; }
function link(document, label, url) {
  const value = node(document, 'a', label); attribute(value, 'href', url); attribute(value, 'target', '_blank'); attribute(value, 'rel', 'noopener noreferrer'); return value;
}
function ordinary(document, label, url) { const value = node(document, 'a', label); attribute(value, 'href', url); return value; }
function filePath(file) {
  if (typeof file === 'string') {
    if (/^file-[a-f0-9]{64}$/.test(file)) return file;
    return encodeURIComponent(file);
  }
  if (typeof file?.path !== 'string') return encodeURIComponent(file?.id || '');
  const parts = file.path.split('/');
  if (file.displayName && file.displayName !== parts.at(-1)) parts[parts.length - 1] = file.displayName;
  return encodeURIComponent(parts.join('/'));
}
export function fileRoute(sessionId, file) { return `/sessions/${encodeURIComponent(sessionId)}/files/${filePath(file)}`; }
export function fileAPI(sessionId, file, mode) { return `/api/sessions/${encodeURIComponent(sessionId)}/files${file ? `/${filePath(file)}` : ''}${mode ? `?mode=${encodeURIComponent(mode)}` : ''}`; }
export function renderFiles(document, files, sessionId) {
  const area = node(document, 'section'); attribute(area, 'id', 'files');
  const list = node(document, 'ul');
  const state = new Map();
  for (const item of document.getElementById?.('files')?.querySelectorAll('details[data-file-directory]') || []) state.set(item.dataset.fileDirectory, item.open);
  const root = { children: new Map(), files: [] };
  for (const file of files) {
    const parts = (file.path || file.name || '').split('/').filter(Boolean);
    const parent = parts.slice(0, -1);
    let branch = root;
    for (const part of parent) {
      if (!branch.children.has(part)) branch.children.set(part, { children: new Map(), files: [] });
      branch = branch.children.get(part);
    }
    branch.files.push(file);
  }
  const fileRow = file => {
    const row = node(document, 'li');
    const label = file.displayName || file.name;
    const value = file.kind === 'unsupported' ? node(document, 'span', label) : ordinary(document, label, fileRoute(sessionId, file));
    if (file.kind !== 'unsupported') { attribute(value, 'target', '_blank'); attribute(value, 'rel', 'noopener noreferrer'); }
    const metadata = `${file.path} · ${file.actor?.login || file.actor?.id || 'unknown'} · ${file.modifiedAt || ''}`;
    attribute(value, 'title', metadata); attribute(value, 'aria-description', metadata);
    row.append(value); return row;
  };
  const branchRows = (branch, parent, prefix = '') => {
    for (const [name, directory] of [...branch.children].sort(([a], [b]) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      const row = node(document, 'li'); const details = node(document, 'details');
      attribute(details, 'data-file-directory', path); if (state.get(path) !== false) attribute(details, 'open', '');
      const summary = node(document, 'summary', name); details.append(summary);
      const children = node(document, 'ul'); branchRows(directory, children, path); details.append(children); row.append(details); parent.append(row);
    }
    for (const file of branch.files) parent.append(fileRow(file));
  };
  branchRows(root, list);
  if (!files.length) list.append(node(document, 'li', 'No SDK files.'));
  area.append(list); return area;
}
export function highlightCode(document, value) {
  const pre = node(document, 'pre');
  const tokens = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|(?<!:)\/\/[^\n]*|(?<![\w/])#[^\n]*|\/\*[\s\S]*?\*\/|\b(?:async|await|const|let|var|function|return|if|else|for|while|class|import|from|export|def|print|true|false|null|None|True|False|new|throw|try|catch|finally|switch|case|break|continue|public|private|static|interface|type)\b|\b\d+(?:\.\d+)?\b)/g;
  let start = 0;
  for (const match of String(value ?? '').matchAll(tokens)) {
    if (match.index > start) pre.append(document.createTextNode(String(value).slice(start, match.index)));
    const text = match[0]; const kind = /^["'`]/.test(text) ? 'string' : /^(?:\/\/|#|\/\*)/.test(text) ? 'comment' : /^\d/.test(text) ? 'number' : 'keyword';
    const token = node(document, 'span', text); attribute(token, 'class', `code-${kind}`); pre.append(token); start = match.index + text.length;
  }
  if (start < String(value ?? '').length) pre.append(document.createTextNode(String(value).slice(start)));
  return pre;
}
function markdownLinks(value) {
  if (value.tag === 'a' && value.attrs?.href) { attribute(value, 'target', '_blank'); attribute(value, 'rel', 'noopener noreferrer'); }
  if (value.children) for (const child of value.children) if (typeof child !== 'string') markdownLinks(child);
  if (value.querySelectorAll) for (const child of value.querySelectorAll('a')) { child.target = '_blank'; child.rel = 'noopener noreferrer'; }
}
export function renderFile(document, file, sourceUrl) {
  const area = node(document, 'section'); attribute(area, 'id', 'file-content');
  if (file.kind === 'unsupported') { area.append(node(document, 'p', 'This file is listed only.')); return area; }
  if (file.kind === 'html') {
    const frame = node(document, 'iframe'); attribute(frame, 'sandbox', 'allow-popups'); attribute(frame, 'referrerpolicy', 'no-referrer'); attribute(frame, 'title', 'Static HTML preview'); attribute(frame, 'srcdoc', filePreviewDocument(file.content)); area.append(frame);
    for (const url of fileLinks(file.content)) area.append(link(document, url, url));
  } else if (file.kind === 'markdown') {
    const value = renderArtifact(document, { type: 'markdown', content: file.content }); markdownLinks(value); area.append(value);
  } else if (file.kind === 'image') {
    const image = node(document, 'img'); attribute(image, 'alt', file.name); attribute(image, 'referrerpolicy', 'no-referrer'); attribute(image, 'src', sourceUrl || fileAPI(file.sessionId, file)); area.append(image);
  } else area.append(highlightCode(document, file.content));
  if (sourceUrl) area.append(link(document, 'Source', sourceUrl));
  return area;
}
