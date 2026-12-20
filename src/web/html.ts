// C-02 page rendering. Every piece of text goes through escapeHtml (A-03);
// pages carry no inline script or style. /static/app.js adds live updates and
// in-page sending; without it the forms work on their own.
import type { Message, SessionSummary, SessionView } from "../sessions/sessions.ts";

export const PROMPT_LIMIT = 20_000;

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function time(date: Date): string {
  const shown = date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `<time datetime="${escapeHtml(date.toISOString())}">${escapeHtml(shown)}</time>`;
}

function layout(title: string, sessions: SessionSummary[], currentId: string | undefined, newError: string | undefined, main: string): string {
  const rows = sessions
    .map((s) => {
      const current = s.id === currentId ? ' aria-current="page"' : "";
      return (
        `<li><a href="/sessions/${escapeHtml(s.id)}"${current}>` +
        `<span class="title">${escapeHtml(s.title)}</span>` +
        `<span class="meta"><span class="state state-${escapeHtml(s.state)}">${escapeHtml(s.state)}</span> ${time(s.lastActivity)}</span>` +
        `</a></li>`
      );
    })
    .join("");
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark">` +
    `<title>${escapeHtml(title)} · Archon-Lite</title>` +
    `<link rel="stylesheet" href="/static/style.css"><script src="/static/app.js" defer></script></head><body><div class="app">` +
    `<nav class="sidebar" aria-label="Sessions"><a class="brand" href="/">Archon-Lite</a>` +
    `<form class="new-session" method="post" action="/sessions">` +
    `<label for="new-prompt">New session</label>` +
    `<textarea id="new-prompt" name="prompt" rows="3" maxlength="${PROMPT_LIMIT}" required></textarea>` +
    (newError ? `<p class="error" role="alert">${escapeHtml(newError)}</p>` : "") +
    `<button type="submit">Start</button></form>` +
    `<ul class="sessions">${rows}</ul>` +
    (rows ? "" : `<p class="empty">No sessions yet.</p>`) +
    `</nav><main${currentId ? ` data-session="${escapeHtml(currentId)}"` : ""}>${main}</main></div></body></html>`
  );
}

export function homePage(sessions: SessionSummary[], newError?: string): string {
  const hint = sessions.length
    ? "Choose a session in the sidebar or start a new one."
    : "Type a request in New session to start talking with Copilot.";
  return layout("Home", sessions, undefined, newError, `<h1>Archon-Lite</h1><p class="hint">${hint}</p>`);
}

const ROLE_LABELS: Record<Message["role"], string> = { user: "You", assistant: "Copilot", notice: "Notice" };

function message(m: Message): string {
  const alert = m.role === "notice" ? ' role="alert"' : "";
  return (
    `<li class="message ${m.role}"${alert}><div class="role">${ROLE_LABELS[m.role]}</div>` +
    `<div class="text">${escapeHtml(m.text)}</div></li>`
  );
}

export function sessionPage(sessions: SessionSummary[], session: SessionView, replyError?: string): string {
  const running = session.state === "running";
  const partial = running
    ? `<li class="message assistant partial" aria-busy="true"><div class="role">Copilot</div>` +
      `<div class="text">${escapeHtml(session.partial ?? "")}</div>` +
      `<div class="status">Copilot is replying… Refresh to see the latest.</div></li>`
    : "";
  const disabled = running ? " disabled" : "";
  const main =
    `<h1 class="session-title">${escapeHtml(session.title)}</h1>` +
    `<ol class="history">${session.messages.map(message).join("")}${partial}</ol>` +
    `<form class="reply" method="post" action="/sessions/${escapeHtml(session.id)}/messages">` +
    `<label for="reply-prompt">Message</label>` +
    `<textarea id="reply-prompt" name="prompt" rows="3" maxlength="${PROMPT_LIMIT}" required${disabled}></textarea>` +
    (replyError ? `<p class="error" role="alert">${escapeHtml(replyError)}</p>` : "") +
    `<button type="submit"${disabled}>Send</button></form>`;
  return layout(session.title, sessions, session.id, undefined, main);
}

/** Unknown session links (saved sessions survive restarts, so this means it never existed here). */
export const LOST_SESSION = "There is no session at this address on this server.";

export function notFoundPage(sessions: SessionSummary[], text: string): string {
  return layout("Not found", sessions, undefined, undefined, `<h1>Not found</h1><p class="hint">${escapeHtml(text)}</p>`);
}

/** The key form (C-02): no stylesheet or script, since nothing but this page and health is open without the key. */
export function accessPage(error?: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>Enter access key · Archon-Lite</title></head><body><main>` +
    `<h1>Enter access key</h1><p>This Archon-Lite server needs its access key. The operator can read it on the server.</p>` +
    `<form method="post" action="/access"><label for="key">Access key</label> ` +
    `<input id="key" name="key" type="password" autocomplete="off" required autofocus> ` +
    (error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "") +
    `<button type="submit">Enter</button></form></main></body></html>`
  );
}

export function errorPage(): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="color-scheme" content="light dark"><title>Error · Archon-Lite</title>` +
    `<link rel="stylesheet" href="/static/style.css"></head><body><main>` +
    `<h1>Something went wrong</h1><p class="hint">The server could not handle this request. <a href="/">Go home</a>.</p>` +
    `</main></body></html>`
  );
}
