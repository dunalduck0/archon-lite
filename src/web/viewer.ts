import type { ResolvedSessionArtifact } from "../sessions/index.ts";
import { escapeHtml, renderSafeMarkdown } from "./markdown.ts";

const THEME_BOOTSTRAP_JS = `(function(){var k="archon-lite-theme";var p="system";try{var s=window.localStorage.getItem(k);if(s==="light"||s==="dark"||s==="system"){p=s;}}catch(_){}var r=p;if(p==="system"){var d=typeof window.matchMedia==="function"&&window.matchMedia("(prefers-color-scheme: dark)").matches;r=d?"dark":"light";}var el=document.documentElement;el.dataset.themePref=p;el.dataset.theme=r;})();`;

export const HTML_SANDBOX_POLICY = "allow-popups allow-popups-to-escape-sandbox";
export const HTML_SRCDOC_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";
export const RAW_IMAGE_CSP = "default-src 'none'; sandbox";

export function encodeArtifactPathForUrl(virtualPath: string): string {
  return virtualPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Inspect the raw request URL BEFORE `new URL(...)` normalizes `..` segments.
 * Returns null for any path traversal, encoded dot/slash/backslash, NUL byte, or malformed path.
 */
export function extractRawArtifactRequest(
  rawUrl: string | undefined,
): { sessionId: string; virtualPath: string } | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return null;
  }
  const withoutFragment = rawUrl.split("#")[0] ?? "";
  const rawPathname = withoutFragment.split("?")[0] ?? "";

  const match = /^\/sessions\/([^/]+)\/files\/(.+)$/.exec(rawPathname);
  if (match === null) {
    return null;
  }

  const rawSessionId = match[1]!;
  const rawRest = match[2]!;

  // Reject unsafe raw sequences BEFORE decoding/normalization can erase them.
  if (
    rawRest.length === 0 ||
    rawRest.startsWith("/") ||
    rawRest.endsWith("/") ||
    rawRest.includes("//") ||
    rawRest.includes("\\") ||
    rawRest.includes("\0") ||
    rawRest.includes("..") ||
    /%2e|%2f|%5c|%00/i.test(rawRest)
  ) {
    return null;
  }

  let sessionId: string;
  try {
    sessionId = decodeURIComponent(rawSessionId);
  } catch {
    return null;
  }
  if (sessionId.length === 0 || sessionId.includes("/") || sessionId.includes("\\")) {
    return null;
  }

  const rawSegments = rawRest.split("/");
  const decodedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg.length === 0) {
      return null;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (
      decoded.length === 0 ||
      decoded === "." ||
      decoded === ".." ||
      decoded === ".git" ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return null;
    }
    decodedSegments.push(decoded);
  }

  return {
    sessionId,
    virtualPath: decodedSegments.join("/"),
  };
}

function isSafeHtmlHref(rawHref: string): boolean {
  const cleaned = rawHref.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("vbscript:") ||
    cleaned.startsWith("data:")
  ) {
    return false;
  }
  return true;
}

function rewriteAnchorTag(attrs: string): string {
  // Remove existing target and rel attributes (quoted or unquoted).
  let cleaned = attrs
    .replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+rel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // Sanitize dangerous href schemes.
  cleaned = cleaned.replace(
    /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_full, prefix: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? "";
      if (!isSafeHtmlHref(value)) {
        return `${prefix}"#"`;
      }
      return `${prefix}"${escapeHtml(value)}"`;
    },
  );

  return `<a${cleaned} target="_blank" rel="noopener noreferrer">`;
}

/**
 * Prepare untrusted HTML for a sandboxed `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">`.
 * Injects strict CSP blocking remote loads and rewrites all `<a>` links to open in a new tab with
 * `target="_blank" rel="noopener noreferrer"`.
 */
export function prepareSandboxedHtmlSrcdoc(rawHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${HTML_SRCDOC_CSP}">`;

  let sanitized = rawHtml
    // Remove <base> tags so relative URLs cannot be hijacked.
    .replace(/<base\b[^>]*>/gi, "")
    // Remove <meta http-equiv="refresh"> redirects.
    .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/gi, "")
    // Rewrite every <a> opening tag to enforce target="_blank" rel="noopener noreferrer".
    .replace(/<a\b([^>]*)>/gi, (_match, attrs: string) => rewriteAnchorTag(attrs));

  if (/<head\b[^>]*>/i.test(sanitized)) {
    sanitized = sanitized.replace(/<head\b[^>]*>/i, (headTag) => `${headTag}\n${cspMeta}`);
  } else if (/<html\b[^>]*>/i.test(sanitized)) {
    sanitized = sanitized.replace(
      /<html\b[^>]*>/i,
      (htmlTag) => `${htmlTag}\n<head>${cspMeta}</head>`,
    );
  } else {
    sanitized = `<!DOCTYPE html><html><head>${cspMeta}</head><body>${sanitized}</body></html>`;
  }

  return sanitized;
}

const CODE_TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:import|export|from|const|let|var|function|return|async|await|if|else|for|while|switch|case|break|continue|class|interface|type|extends|implements|new|try|catch|finally|throw|true|false|null|undefined|readonly|public|private|protected|def|fn|pub|struct|enum|match)\b|\b\d+(?:\.\d+)?\b)/g;

/**
 * HTML-escaped syntax highlighting for code/text artifacts.
 * Every emitted character is HTML-escaped; raw tags can never execute.
 */
export function highlightCodeSafe(source: string): string {
  let result = "";
  let lastIndex = 0;
  CODE_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CODE_TOKEN_RE.exec(source)) !== null) {
    if (match.index > lastIndex) {
      result += escapeHtml(source.slice(lastIndex, match.index));
    }
    const token = match[0]!;
    let cls = "hl-kw";
    if (token.startsWith("//") || token.startsWith("/*") || token.startsWith("#")) {
      cls = "hl-comment";
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) {
      cls = "hl-string";
    } else if (/^\d/.test(token)) {
      cls = "hl-number";
    }
    result += `<span class="${cls}">${escapeHtml(token)}</span>`;
    lastIndex = match.index + token.length;
  }

  if (lastIndex < source.length) {
    result += escapeHtml(source.slice(lastIndex));
  }
  return result;
}

function formatViewerTime(iso: string): string {
  const trimmed = iso.trim();
  if (trimmed.length >= 19) {
    return `${trimmed.slice(0, 10)} ${trimmed.slice(11, 19)} UTC`;
  }
  return trimmed;
}

export function renderArtifactViewerPage(options: {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly artifact: ResolvedSessionArtifact;
  readonly nonce: string;
}): string {
  const { sessionId, sessionTitle, artifact, nonce } = options;
  const { entry } = artifact;
  const encodedSession = encodeURIComponent(sessionId);
  const encodedPath = encodeArtifactPathForUrl(entry.virtualPath);
  const rawImageUrl = `/sessions/${encodedSession}/files/${encodedPath}?raw=1`;

  let toggleBarHtml = "";
  let bodyHtml = "";

  if (entry.kind === "markdown") {
    const text = artifact.text ?? "";
    toggleBarHtml = `<div class="viewer-tabs" role="tablist" aria-label="View mode" data-viewer-tabs>
      <button type="button" class="btn btn-secondary btn-sm is-active" role="tab" aria-selected="true" data-viewer-tab="preview">Preview</button>
      <button type="button" class="btn btn-secondary btn-sm" role="tab" aria-selected="false" data-viewer-tab="code">Code</button>
    </div>`;
    bodyHtml = `<section class="viewer-panel markdown-body" data-viewer-panel="preview">${renderSafeMarkdown(text)}</section>
    <section class="viewer-panel" data-viewer-panel="code" hidden><pre class="code-viewer" data-code-viewer><code>${highlightCodeSafe(text)}</code></pre></section>`;
  } else if (entry.kind === "html") {
    const text = artifact.text ?? "";
    const srcdoc = prepareSandboxedHtmlSrcdoc(text);
    toggleBarHtml = `<div class="viewer-tabs" role="tablist" aria-label="View mode" data-viewer-tabs>
      <button type="button" class="btn btn-secondary btn-sm is-active" role="tab" aria-selected="true" data-viewer-tab="preview">Preview</button>
      <button type="button" class="btn btn-secondary btn-sm" role="tab" aria-selected="false" data-viewer-tab="code">Code</button>
    </div>`;
    bodyHtml = `<section class="viewer-panel viewer-panel--html" data-viewer-panel="preview">
      <iframe class="html-preview-frame" data-html-preview-frame title="${escapeHtml(entry.name)}" sandbox="${HTML_SANDBOX_POLICY}" referrerpolicy="no-referrer" srcdoc="${escapeHtml(srcdoc)}"></iframe>
    </section>
    <section class="viewer-panel" data-viewer-panel="code" hidden><pre class="code-viewer" data-code-viewer><code>${highlightCodeSafe(text)}</code></pre></section>`;
  } else if (entry.kind === "image") {
    bodyHtml = `<section class="viewer-panel viewer-panel--image" data-viewer-panel="image">
      <img class="image-preview" data-image-preview src="${escapeHtml(rawImageUrl)}" alt="${escapeHtml(entry.name)}">
    </section>`;
  } else {
    const text = artifact.text ?? "";
    bodyHtml = `<section class="viewer-panel" data-viewer-panel="code"><pre class="code-viewer" data-code-viewer><code>${highlightCodeSafe(text)}</code></pre></section>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(entry.virtualPath)} · ${escapeHtml(sessionTitle)} · Archon-Lite</title>
  <script nonce="${escapeHtml(nonce)}">${THEME_BOOTSTRAP_JS}</script>
  <link rel="stylesheet" href="/assets/styles.css">
  <script src="/assets/app.js" defer></script>
</head>
<body class="viewer-body">
  <header class="viewer-header" data-artifact-viewer data-artifact-kind="${escapeHtml(entry.kind)}" data-artifact-path="${escapeHtml(entry.virtualPath)}">
    <div class="viewer-header-info">
      <a class="viewer-back-link" href="/sessions/${encodedSession}">← ${escapeHtml(sessionTitle)}</a>
      <h1 class="viewer-title">${escapeHtml(entry.virtualPath)}</h1>
      <div class="viewer-meta">
        <span data-viewer-author>Author: <strong>${escapeHtml(entry.authorLogin)}</strong></span>
        <span data-viewer-run>Run: <code>${escapeHtml(entry.runId)}</code></span>
        <time datetime="${escapeHtml(entry.modifiedAt)}" data-viewer-mtime>${escapeHtml(formatViewerTime(entry.modifiedAt))}</time>
      </div>
    </div>
    <div class="viewer-header-actions">
      ${toggleBarHtml}
    </div>
  </header>
  <main class="viewer-main">
    ${bodyHtml}
  </main>
</body>
</html>`;
}
