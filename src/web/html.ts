// C-02 page rendering. Every piece of text goes through escapeHtml (A-03);
// pages carry no inline script or style. /static/app.js adds live updates and
// in-page sending; without it the forms work on their own.
import { randomUUID } from "node:crypto";
import { ANSWER_LIMIT, RUN_LABELS } from "../sessions/sessions.ts";
import type { BlockedCard, BlockedReason, Capacity, Message, RunStatus, RunView, SessionSummary, SessionView } from "../sessions/sessions.ts";

export const PROMPT_LIMIT = 20_000;
/** The Repository field's length: owner (39), "/" and name (100). */
export const REPOSITORY_FIELD_LIMIT = 140;
/** Sessions refused the Repository field (C-02). */
export const INVALID_REPOSITORY = "Enter the repository as owner/name.";
/** The only avatar origin the content security policy allows (C-02). */
export const AVATAR_ORIGIN = "https://avatars.githubusercontent.com";
export const SIGNIN_FAILED = "Sign-in did not finish. Try again.";
/** The device code ran out before it was entered (or GitHub said `expired_token`). */
export const SIGNIN_EXPIRED = "The code expired before it was entered on GitHub.";
/** The user cancelled on GitHub (`access_denied`). */
export const SIGNIN_DENIED = "The sign-in was cancelled on GitHub.";
/** Beyond 5 pending sign-ins server-wide (C-02). */
export const SIGNIN_BUSY = "Too many sign-ins in progress. Try again in a few minutes.";

/** The signed-in account shown in the sidebar's menu, with its sign-out form's anti-forgery token. */
export interface Account {
  login: string;
  avatarUrl: string;
  formToken: string;
}

/** What a page's forms show again: the send form's request ID (default a new one) and, after an outage or refusal, the text typed. */
export interface Draft {
  requestId?: string;
  prompt?: string;
  repository?: string;
  /** An answer refused or not saved, shown again in its run's answer box. */
  answer?: string;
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
  newDraft: Draft = {},
  mainAttributes = "",
): string {
  const rows = sessions
    .map((s) => {
      const current = s.id === currentId ? ' aria-current="page"' : "";
      return (
        `<li><a href="/sessions/${escapeHtml(s.id)}"${current}>` +
        `<span class="title">${escapeHtml(s.title)}</span>` +
        `<span class="meta">${runState("span", "state", s.status)} ${time(s.lastActivity)}</span>` +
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
    requestIdField(newDraft) +
    `<label for="new-prompt">New session</label>` +
    `<textarea id="new-prompt" name="prompt" rows="3" maxlength="${PROMPT_LIMIT}" required>${escapeHtml(newDraft.prompt ?? "")}</textarea>` +
    `<label for="new-repository">Repository <span class="optional">(optional, owner/name)</span></label>` +
    `<input id="new-repository" name="repository" type="text" maxlength="${REPOSITORY_FIELD_LIMIT}" autocomplete="off" spellcheck="false"` +
    `${newDraft.repository ? ` value="${escapeHtml(newDraft.repository)}"` : ""}>` +
    (newError ? `<p class="error" role="alert">${escapeHtml(newError)}</p>` : "") +
    `<button type="submit">Start</button></form>` +
    `<ul class="sessions">${rows}</ul>` +
    (rows ? "" : `<p class="empty">No sessions yet.</p>`) +
    accountMenu(account) +
    `</nav><main${currentId ? ` data-session="${escapeHtml(currentId)}"` : ""}${mainAttributes}>${main}</main></div></body></html>`
  );
}

/** A run state as text with its class, such as `<span class="state state-queued">Queued</span>` (C-02). */
function runState(tag: string, className: string, status: RunStatus): string {
  return `<${tag} class="${className} state-${escapeHtml(status)}">${escapeHtml(RUN_LABELS[status])}</${tag}>`;
}

/** The form's hidden request ID: the draft's own after an outage, else a new random UUID (C-02). */
function requestIdField(draft: Draft): string {
  return `<input type="hidden" name="requestId" value="${escapeHtml(draft.requestId ?? randomUUID())}">`;
}

/** "Runs at a time: 4 (8 cores, 7.9 GiB available at start)" (C-02). */
function capacityText(capacity: Capacity): string {
  const gib = (capacity.memAvailableKiB / (1024 * 1024)).toFixed(1);
  return `Runs at a time: ${capacity.slots} (${capacity.cores} ${capacity.cores === 1 ? "core" : "cores"}, ${gib} GiB available at start)`;
}

export function homePage(account: Account, sessions: SessionSummary[], newError?: string, capacity?: Capacity, draft?: Draft): string {
  const hint = sessions.length
    ? "Choose a session in the sidebar or start a new one."
    : "Type a request in New session to start talking with Copilot.";
  const footer = capacity ? `<footer class="capacity">${escapeHtml(capacityText(capacity))}</footer>` : "";
  return layout(account, "Home", sessions, undefined, newError, `<h1>Archon-Lite</h1><p class="hint">${hint}</p>${footer}`, draft);
}

const ROLE_LABELS: Record<Message["role"], string> = { user: "You", assistant: "Copilot", notice: "Notice", tool: "Tool", question: "Question", answer: "Answer" };

/**
 * Which question entries show as cancelled or as still awaiting an answer, `open` (C-02): a
 * question followed by another of its run is cancelled; its run's last is `open` while the run
 * is asking, else cancelled (a Stop or the run's end cancelled it); one followed by its answer is
 * neither. The same rule as app.js.
 */
function questionStates(messages: readonly Message[], runs: ReadonlyMap<string, RunView>): Map<number, "open" | "cancelled"> {
  const states = new Map<number, "open" | "cancelled">();
  messages.forEach((m, index) => {
    if (m.role !== "question" || m.runId === undefined) return;
    const next = messages.slice(index + 1).find((later) => later.runId === m.runId && (later.role === "question" || later.role === "answer"));
    if (next?.role === "answer") return;
    states.set(index, !next && runs.get(m.runId)?.asking ? "open" : "cancelled");
  });
  return states;
}

/** The answer box under an open question of a waiting run: a plain form post with the page's token (C-02). */
function answerForm(account: Account, sessionId: string, run: RunView, draft: string): string {
  const field = `answer-${escapeHtml(run.id)}`;
  return (
    `<form class="answer" method="post" action="/sessions/${escapeHtml(sessionId)}/runs/${escapeHtml(run.id)}/answer">` +
    `<input type="hidden" name="form_token" value="${escapeHtml(account.formToken)}">` +
    `<label for="${field}">Your answer</label>` +
    `<textarea id="${field}" name="answer" rows="3" maxlength="${ANSWER_LIMIT}" required>${escapeHtml(draft)}</textarea>` +
    `<button type="submit">Answer</button></form>`
  );
}

/** "name · arguments · status", leaving out an empty summary (C-02). */
export function toolLabel(toolName: string, summary: string, status: string): string {
  return [toolName, summary, status].filter((part) => part !== "").join(" · ");
}

/** A closed, expandable tool entry whose body is the literal output (C-02, A-03). */
function toolEntry(toolName: string, summary: string, status: string, text: string): string {
  return (
    `<li class="message tool tool-${escapeHtml(status)}"><div class="role">Tool</div>` +
    `<details><summary>${escapeHtml(toolLabel(toolName, summary, status))}</summary>` +
    `<pre class="text">${escapeHtml(text)}</pre></details></li>`
  );
}

/** A run's Stop or Resume: a plain form post with the page's anti-forgery token (C-02); Sessions checks the author. */
function runControl(account: Account, sessionId: string, run: RunView, action: "stop" | "resume"): string {
  return (
    `<form class="run-control ${action}" method="post" action="/sessions/${escapeHtml(sessionId)}/runs/${escapeHtml(run.id)}/${action}">` +
    `<input type="hidden" name="form_token" value="${escapeHtml(account.formToken)}">` +
    `<button type="submit">${action === "stop" ? "Stop" : "Resume"}</button></form>`
  );
}

/** The controls a run allows now (C-02). */
function runControls(account: Account, sessionId: string, run: RunView): string {
  return (run.canStop ? runControl(account, sessionId, run, "stop") : "") + (run.canResume ? runControl(account, sessionId, run, "resume") : "");
}

/** A blocked card's next action, by reason (C-02); `app.js` shows the same. */
export const BLOCKED_NEXT_ACTIONS: Readonly<Record<BlockedReason, string>> = {
  "context-lost": "Resume to start this task again in a fresh conversation that checks the working copy first, or Stop it.",
  "no-progress": "Check the working copy, then Resume to try again, or Stop it.",
};
/** Added while queued runs wait behind the blocked run, which can then only be stopped (C-03). */
export const BLOCKED_BEHIND = "Resume is possible once nothing is queued behind it.";

/** What the card names as the last confirmed step: the run's last finished tool entry, if any (C-03). */
function lastStepLabel(card: BlockedCard): string {
  return card.lastStep ? toolLabel(card.lastStep.toolName, card.lastStep.summary, card.lastStep.status) : "none";
}

/** A blocked run's card under its prompt: reason, last confirmed step and next action, all escaped (C-02, A-03). */
function blockedCard(run: RunView): string {
  if (!run.blocked) return "";
  const next = BLOCKED_NEXT_ACTIONS[run.blocked.reason] + (run.canResume ? "" : ` ${BLOCKED_BEHIND}`);
  return (
    `<div class="blocked-card" role="status"><p class="blocked-reason">${escapeHtml(run.blocked.notice)}</p>` +
    `<p class="last-step">Last confirmed step: ${escapeHtml(lastStepLabel(run.blocked))}</p>` +
    `<p class="next-action">${escapeHtml(next)}</p></div>`
  );
}

function message(m: Message, runs: ReadonlyMap<string, RunView>, controls: (run: RunView) => string, question: (run: RunView) => string): string {
  if (m.role === "tool") return toolEntry(m.toolName ?? "", m.summary ?? "", m.status ?? "", m.text);
  const alert = m.role === "notice" ? ' role="alert"' : "";
  const run = m.runId !== undefined ? runs.get(m.runId) : undefined;
  // A run's prompt shows the run's state, its blocked card and its controls; its question, where it stands (C-02).
  const extra = !run ? "" : m.role === "user" ? runState("div", "run-state", run.status) + blockedCard(run) + controls(run) : m.role === "question" ? question(run) : "";
  return (
    `<li class="message ${m.role}"${alert}><div class="role">${ROLE_LABELS[m.role]}</div>` +
    `<div class="text">${escapeHtml(m.text)}</div>${extra}</li>`
  );
}

/** Runs listed by their prompts' first lines, each with its state and controls. */
function runList(runs: RunView[], className: string, heading: string, controls: (run: RunView) => string): string {
  if (runs.length === 0) return "";
  const items = runs.map((run) => `<li data-run="${escapeHtml(run.id)}">${escapeHtml(run.firstLine)}${runState("span", "run-state", run.status)}${controls(run)}</li>`);
  return `<section class="${className}" aria-label="${heading}"><h2>${heading} (${runs.length})</h2><ol>${items.join("")}</ol></section>`;
}

/**
 * The runs waiting to start, oldest first, with Stop; then the runs withdrawn before they started,
 * whose prompts never joined the history, with Resume while the session is free (C-02).
 */
function queuedList(session: SessionView, controls: (run: RunView) => string): string {
  return (
    runList(session.runs.filter((run) => run.state === "queued"), "queued", "Queued", controls) +
    runList(session.runs.filter((run) => run.state === "stopped" && !run.started), "withdrawn", "Withdrawn", controls)
  );
}

/**
 * A session's page, rendered at its committed sequence `eventSeq` by the server process `boot`:
 * its stream continues from there, and its view is kept for the page's script (C-02, A-35).
 */
export function sessionPage(account: Account, sessions: SessionSummary[], session: SessionView, boot: string, replyError?: string, draft: Draft = {}, controlError?: string): string {
  const executing = session.partial !== null;
  const tool = executing && session.runningTool ? toolEntry(session.runningTool.toolName, session.runningTool.summary, "running", "") : "";
  const partial = executing
    ? `<li class="message assistant partial" aria-busy="true"><div class="role">Copilot</div>` +
      `<div class="text">${escapeHtml(session.partial ?? "")}</div>` +
      `<div class="status">Copilot is replying… Refresh to see the latest.</div></li>`
    : "";
  const repository =
    session.repository !== null && session.branch !== null
      ? `<p class="session-repository"><span class="repository">${escapeHtml(session.repository)}</span>` +
        ` · <span class="branch">${escapeHtml(session.branch)}</span></p>`
      : "";
  const runs = new Map(session.runs.map((run) => [run.id, run]));
  const controls = (run: RunView) => runControls(account, session.id, run);
  const states = questionStates(session.messages, runs);
  const history = session.messages.map((m, index) =>
    message(m, runs, controls, (run) => {
      const state = states.get(index);
      if (state === "cancelled") return `<div class="question-state">Cancelled</div>`;
      return state === "open" && run.state === "waiting" ? answerForm(account, session.id, run, draft.answer ?? "") : "";
    }),
  );
  const main =
    `<h1 class="session-title">${escapeHtml(session.title)}</h1>` +
    repository +
    runState("p", "session-status", session.status) +
    (controlError ? `<p class="error control" role="alert">${escapeHtml(controlError)}</p>` : "") +
    `<ol class="history">${history.join("")}${tool}${partial}</ol>` +
    queuedList(session, controls) +
    `<form class="reply" method="post" action="/sessions/${escapeHtml(session.id)}/messages">` +
    requestIdField(draft) +
    `<label for="reply-prompt">Message</label>` +
    `<textarea id="reply-prompt" name="prompt" rows="3" maxlength="${PROMPT_LIMIT}" required>${escapeHtml(draft.prompt ?? "")}</textarea>` +
    (replyError ? `<p class="error" role="alert">${escapeHtml(replyError)}</p>` : "") +
    `<button type="submit">Send</button></form>`;
  const stream = ` data-seq="${session.eventSeq}" data-boot="${escapeHtml(boot)}" data-view="${escapeHtml(JSON.stringify(session))}"`;
  return layout(account, session.title, sessions, session.id, undefined, main, {}, stream);
}

/** Unknown session links (saved sessions survive restarts, so this means it never existed here). */
export const LOST_SESSION = "There is no session at this address on this server.";

export function notFoundPage(account: Account, sessions: SessionSummary[], text: string): string {
  return layout(account, "Not found", sessions, undefined, undefined, `<h1>Not found</h1><p class="hint">${escapeHtml(text)}</p>`);
}

/** A page outside the app: no sidebar, and no script unless asked (the device page's status check). */
function standalone(title: string, main: string, attributes = ""): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} · Archon-Lite</title>` +
    `<link rel="stylesheet" href="/static/style.css">${attributes ? `<script src="/static/app.js" defer></script>` : ""}</head>` +
    `<body><main class="standalone"${attributes}>${main}</main></body></html>`
  );
}

/** The sign-in page (C-02), with a fixed reason after a sign-in that did not finish and then the button "Try again". */
export function signinPage(error?: string, button = "Sign in with GitHub"): string {
  return standalone(
    "Sign in",
    `<h1>Sign in</h1><p class="hint">This Archon-Lite server admits only its owner's GitHub account.</p>` +
      (error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "") +
      `<form class="signin" method="post" action="/auth/github"><button type="submit">${escapeHtml(button)}</button></form>`,
  );
}

/**
 * The code to enter on GitHub (C-02): the user code in monospace and a link to GitHub's device
 * page in a new tab. app.js asks the status route and moves on; without it, Refresh does.
 */
export function devicePage(userCode: string, verificationUri: string): string {
  return standalone(
    "Sign in",
    `<h1>Sign in with GitHub</h1>` +
      `<p class="hint">Enter this code on GitHub's device page, then come back here.</p>` +
      `<p class="user-code"><code>${escapeHtml(userCode)}</code></p>` +
      `<p><a class="verification" href="${escapeHtml(verificationUri)}" target="_blank" rel="noopener noreferrer">${escapeHtml(verificationUri)}</a></p>` +
      `<p class="hint">This page moves on once GitHub has the code. <a class="refresh" href="/signin/device">Refresh</a></p>`,
    ` data-signin="device"`,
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
