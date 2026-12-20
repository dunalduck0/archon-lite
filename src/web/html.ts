// C-02 page rendering. Every piece of text goes through escapeHtml (A-03);
// pages carry no inline script or style. /static/app.js adds live updates and
// in-page sending; without it the forms work on their own.
import type { Message, SessionSummary, SessionView } from "../sessions/sessions.ts";

export const PROMPT_LIMIT = 20_000;
/** The only avatar origin the content security policy allows (C-02). */
export const AVATAR_ORIGIN = "https://avatars.githubusercontent.com";
export const SIGNIN_FAILED = "Sign-in did not finish. Try again.";

/** The signed-in account shown in the sidebar's menu, with its sign-out form's anti-forgery token. */
export interface Account {
  login: string;
  avatarUrl: string;
  formToken: string;
}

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

/** True only for an https URL on the GitHub avatar host; anything else shows the login's first letter. */
function githubAvatar(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === AVATAR_ORIGIN && parsed.username === "" && parsed.password === "" && url.startsWith(`${AVATAR_ORIGIN}/`);
  } catch {
    return false;
  }
}

/** The account menu: avatar (or first letter) and login, opening to the sign-out form. */
function accountMenu(account: Account): string {
  const letter = [...account.login][0]?.toUpperCase() ?? "?";
  const avatar = githubAvatar(account.avatarUrl)
    ? `<img class="avatar" src="${escapeHtml(account.avatarUrl)}" alt="" width="24" height="24">`
    : `<span class="avatar letter" aria-hidden="true">${escapeHtml(letter)}</span>`;
  return (
    `<details class="account"><summary>${avatar}<span class="login">${escapeHtml(account.login)}</span></summary>` +
    `<form class="signout" method="post" action="/signout">` +
    `<input type="hidden" name="form_token" value="${escapeHtml(account.formToken)}">` +
    `<button type="submit">Sign out</button></form></details>`
  );
}

function layout(
  account: Account,
  title: string,
  sessions: SessionSummary[],
  currentId: string | undefined,
  newError: string | undefined,
  main: string,
): string {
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
    accountMenu(account) +
    `</nav><main${currentId ? ` data-session="${escapeHtml(currentId)}"` : ""}>${main}</main></div></body></html>`
  );
}

export function homePage(account: Account, sessions: SessionSummary[], newError?: string): string {
  const hint = sessions.length
    ? "Choose a session in the sidebar or start a new one."
    : "Type a request in New session to start talking with Copilot.";
  return layout(account, "Home", sessions, undefined, newError, `<h1>Archon-Lite</h1><p class="hint">${hint}</p>`);
}

const ROLE_LABELS: Record<Message["role"], string> = { user: "You", assistant: "Copilot", notice: "Notice" };

function message(m: Message): string {
  const alert = m.role === "notice" ? ' role="alert"' : "";
  return (
    `<li class="message ${m.role}"${alert}><div class="role">${ROLE_LABELS[m.role]}</div>` +
    `<div class="text">${escapeHtml(m.text)}</div></li>`
  );
}

export function sessionPage(account: Account, sessions: SessionSummary[], session: SessionView, replyError?: string): string {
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
  return layout(account, session.title, sessions, session.id, undefined, main);
}

/** Unknown session links (saved sessions survive restarts, so this means it never existed here). */
export const LOST_SESSION = "There is no session at this address on this server.";

export function notFoundPage(account: Account, sessions: SessionSummary[], text: string): string {
  return layout(account, "Not found", sessions, undefined, undefined, `<h1>Not found</h1><p class="hint">${escapeHtml(text)}</p>`);
}

/** A page outside the app: no sidebar and no script, since it is open without sign-in. */
function standalone(title: string, main: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} · Archon-Lite</title>` +
    `<link rel="stylesheet" href="/static/style.css"></head><body><main class="standalone">${main}</main></body></html>`
  );
}

/** The sign-in page (C-02), with a fixed reason after a sign-in that did not finish. */
export function signinPage(error?: string): string {
  return standalone(
    "Sign in",
    `<h1>Sign in</h1><p class="hint">This Archon-Lite server admits only its owner's GitHub account.</p>` +
      (error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "") +
      `<form class="signin" method="post" action="/auth/github"><button type="submit">Sign in with GitHub</button></form>`,
  );
}

/** Another GitHub account signed in: no cookie, nothing stored (A-23). */
export function notAdmittedPage(): string {
  return standalone(
    "Not admitted",
    `<h1>Not admitted</h1><p class="hint">This Archon-Lite server admits only its owner's GitHub account. ` +
      `<a href="/signin">Back to sign in</a>.</p>`,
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
