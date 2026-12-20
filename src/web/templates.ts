import type { RunSnapshot, SessionSnapshot, SessionSummary, TurnSnapshot } from "../sessions/index.ts";
import { escapeHtml, renderSafeMarkdown } from "./markdown.ts";

const THEME_BOOTSTRAP_JS = `(function(){var k="archon-lite-theme";var p="system";try{var s=window.localStorage.getItem(k);if(s==="light"||s==="dark"||s==="system"){p=s;}}catch(_){}var r=p;if(p==="system"){var d=typeof window.matchMedia==="function"&&window.matchMedia("(prefers-color-scheme: dark)").matches;r=d?"dark":"light";}var el=document.documentElement;el.dataset.themePref=p;el.dataset.theme=r;})();`;

function renderLayout(options: {
  title: string;
  nonce: string;
  sessions: readonly SessionSummary[];
  activeSessionId?: string;
  mainHtml: string;
}): string {
  const sidebarItems =
    options.sessions.length === 0
      ? `<p class="sidebar-empty">No sessions yet.</p>`
      : `<ul class="sidebar-list">${options.sessions
          .map((session) => {
            const isCurrent = session.id === options.activeSessionId;
            const statusBadge = session.activeRunStatus
              ? `<span class="status-pill status-pill--${escapeHtml(session.activeRunStatus)}">${escapeHtml(session.activeRunStatus)}</span>`
              : "";
            return `<li class="sidebar-item"><a class="sidebar-link${isCurrent ? " is-active" : ""}" href="/sessions/${encodeURIComponent(session.id)}"${isCurrent ? ' aria-current="page"' : ""}><span class="sidebar-link-title">${escapeHtml(session.title)}</span>${statusBadge}</a></li>`;
          })
          .join("")}</ul>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(options.title)} · Archon-Lite</title>
  <script nonce="${escapeHtml(options.nonce)}">${THEME_BOOTSTRAP_JS}</script>
  <link rel="stylesheet" href="/assets/styles.css">
  <script src="/assets/markdown.js" defer></script>
  <script src="/assets/app.js" defer></script>
</head>
<body>
  <div class="app-shell">
    <aside id="sidebar" class="sidebar" aria-label="Sessions sidebar" data-sidebar>
      <div class="sidebar-header">
        <a class="brand" href="/">Archon-Lite</a>
        <button type="button" class="icon-btn" data-sidebar-toggle aria-controls="sidebar" aria-expanded="true" aria-label="Collapse sidebar">«</button>
      </div>
      <div class="sidebar-actions">
        <a class="btn btn-secondary btn-block" href="/#new-session">+ New session</a>
      </div>
      <nav class="sidebar-nav" aria-label="Recent sessions">
        <div class="sidebar-section-label">Sessions</div>
        ${sidebarItems}
      </nav>
      <div class="sidebar-footer">
        <div class="theme-switcher" role="group" aria-label="Theme" data-theme-switcher>
          <span class="theme-label">Theme</span>
          <div class="theme-options">
            <button type="button" class="theme-btn" data-theme-option="system" aria-pressed="false">System</button>
            <button type="button" class="theme-btn" data-theme-option="light" aria-pressed="false">Light</button>
            <button type="button" class="theme-btn" data-theme-option="dark" aria-pressed="false">Dark</button>
          </div>
        </div>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <button type="button" class="icon-btn topbar-toggle" data-sidebar-toggle aria-controls="sidebar" aria-expanded="true" aria-label="Toggle sidebar">☰</button>
        <a class="topbar-brand" href="/">Sessions</a>
      </header>
      <main class="main-content">
        ${options.mainHtml}
      </main>
    </div>
  </div>
</body>
</html>`;
}

export function renderHomePage(options: {
  sessions: readonly SessionSummary[];
  nonce: string;
}): string {
  const listHtml =
    options.sessions.length === 0
      ? `<div class="empty-state"><p>No local sessions yet. Create one above to start chatting.</p></div>`
      : `<ul class="session-list" data-session-list>${options.sessions
          .map((session) => {
            const statusPill = session.activeRunStatus
              ? `<span class="status-pill status-pill--${escapeHtml(session.activeRunStatus)}">${escapeHtml(session.activeRunStatus)}</span>`
              : "";
            return `<li class="session-row">
              <a class="session-link" href="/sessions/${encodeURIComponent(session.id)}">
                <div class="session-row-main">
                  <span class="session-row-title">${escapeHtml(session.title)}</span>
                  ${statusPill}
                </div>
                <div class="session-row-meta">
                  <code class="mono-id">${escapeHtml(session.id.slice(0, 8))}</code>
                  <span>${session.turnCount} ${session.turnCount === 1 ? "turn" : "turns"}</span>
                </div>
              </a>
            </li>`;
          })
          .join("")}</ul>`;

  const mainHtml = `
    <div class="home-container">
      <section id="new-session" class="card new-session-card" aria-labelledby="new-session-heading">
        <h1 id="new-session-heading" class="page-title">Sessions</h1>
        <form class="new-session-form" method="POST" action="/sessions" data-new-session-form>
          <label class="sr-only" for="session-title">Session title</label>
          <input id="session-title" class="text-input" type="text" name="title" placeholder="Session title (optional)" autocomplete="off">
          <button type="submit" class="btn btn-primary">New session</button>
        </form>
      </section>

      <section class="sessions-section" aria-labelledby="sessions-list-heading">
        <h2 id="sessions-list-heading" class="section-title">All local sessions</h2>
        ${listHtml}
      </section>
    </div>
  `;

  return renderLayout({
    title: "Sessions",
    nonce: options.nonce,
    sessions: options.sessions,
    mainHtml,
  });
}

function canStopRun(status: RunSnapshot["status"]): boolean {
  return status === "running" || status === "waiting" || status === "blocked";
}

function renderRunControls(sessionId: string, run: RunSnapshot): string {
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRun = encodeURIComponent(run.id);
  const parts: string[] = [];

  if (canStopRun(run.status)) {
    parts.push(
      `<form class="inline-action-form" method="POST" action="/sessions/${encodedSession}/runs/${encodedRun}/stop" data-run-action="stop" data-run-id="${escapeHtml(run.id)}"><button type="submit" class="btn btn-danger btn-sm" data-stop-run="${escapeHtml(run.id)}">Stop</button></form>`,
    );
  }
  if (run.status === "stopped") {
    parts.push(
      `<form class="inline-action-form" method="POST" action="/sessions/${encodedSession}/runs/${encodedRun}/resume" data-run-action="resume" data-run-id="${escapeHtml(run.id)}"><button type="submit" class="btn btn-secondary btn-sm" data-resume-run="${escapeHtml(run.id)}">Resume</button></form>`,
    );
  }

  return parts.join("");
}

function renderRunQuestion(sessionId: string, run: RunSnapshot): string {
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRun = encodeURIComponent(run.id);
  const isWaiting = run.status === "waiting" && run.pendingQuestion !== undefined;
  const questionText = isWaiting ? run.pendingQuestion!.prompt : "";

  return `<div class="run-question" data-run-question="${escapeHtml(run.id)}"${isWaiting ? "" : " hidden"}>
    <div class="run-question-label">Question from assistant</div>
    <p class="run-question-prompt" data-run-question-text="${escapeHtml(run.id)}">${escapeHtml(questionText)}</p>
    <form class="answer-form" method="POST" action="/sessions/${encodedSession}/runs/${encodedRun}/answer" data-run-action="answer" data-run-id="${escapeHtml(run.id)}">
      <label class="sr-only" for="answer-${escapeHtml(run.id)}">Answer</label>
      <input id="answer-${escapeHtml(run.id)}" class="text-input answer-input" type="text" name="answer" placeholder="Type your answer..." autocomplete="off" data-answer-input="${escapeHtml(run.id)}">
      <button type="submit" class="btn btn-primary btn-sm" data-answer-submit="${escapeHtml(run.id)}">Answer</button>
    </form>
  </div>`;
}

function renderTurn(
  sessionId: string,
  turn: TurnSnapshot,
  runById: ReadonlyMap<string, RunSnapshot>,
): string {
  const run = turn.runId !== undefined ? runById.get(turn.runId) : undefined;
  const roleLabel = turn.role === "user" ? "You" : "Assistant";
  const bodyHtml =
    turn.role === "assistant"
      ? renderSafeMarkdown(turn.content)
      : `<p>${escapeHtml(turn.content).replace(/\r?\n/g, "<br>")}</p>`;

  const showError =
    run !== undefined &&
    (run.status === "failed" || run.status === "blocked") &&
    Boolean(run.errorMessage);

  const runFooter =
    turn.role === "assistant" && run !== undefined
      ? `<div class="run-meta" data-run-meta="${escapeHtml(run.id)}">
          <div class="run-meta-row">
            <span class="status-pill status-pill--${escapeHtml(run.status)}" data-run-badge="${escapeHtml(run.id)}">${escapeHtml(run.status)}</span>
            <div class="run-controls" data-run-controls="${escapeHtml(run.id)}">${renderRunControls(sessionId, run)}</div>
          </div>
          ${renderRunQuestion(sessionId, run)}
          ${
            showError
              ? `<div class="run-error" role="alert" data-run-error="${escapeHtml(run.id)}">${escapeHtml(run.errorMessage!)}</div>`
              : `<div class="run-error" role="alert" data-run-error="${escapeHtml(run.id)}" hidden></div>`
          }
        </div>`
      : "";

  return `<article class="message message--${turn.role}" data-turn-id="${escapeHtml(turn.id)}"${turn.runId ? ` data-run-id="${escapeHtml(turn.runId)}"` : ""}>
    <div class="message-role">${roleLabel}</div>
    <div class="message-body markdown-body" data-turn-content="${escapeHtml(turn.id)}">${bodyHtml}</div>
    ${runFooter}
  </article>`;
}

export function renderSessionPage(options: {
  session: SessionSnapshot;
  sessions: readonly SessionSummary[];
  nonce: string;
  errorMessage?: string;
}): string {
  const { session } = options;
  const runById = new Map<string, RunSnapshot>(session.runs.map((run) => [run.id, run]));

  const latestRun = session.runs.at(-1);
  const headerStatus = latestRun
    ? `<span class="status-pill status-pill--${escapeHtml(latestRun.status)}" data-session-status>${escapeHtml(latestRun.status)}</span>`
    : `<span class="status-pill status-pill--idle" data-session-status>idle</span>`;

  const turnsHtml =
    session.turns.length === 0
      ? `<p class="empty-conversation" data-empty-conversation>Submit a prompt below to start streaming a response.</p>`
      : session.turns.map((turn) => renderTurn(session.id, turn, runById)).join("\n");

  const errorBannerHtml = options.errorMessage
    ? `<div class="form-error" role="alert" data-form-error>${escapeHtml(options.errorMessage)}</div>`
    : `<div class="form-error" role="alert" data-form-error hidden></div>`;

  const mainHtml = `
    <div class="session-container">
      <header class="session-header">
        <div class="session-header-info">
          <h1 class="session-title">${escapeHtml(session.title)}</h1>
          <code class="session-id">${escapeHtml(session.id)}</code>
        </div>
        <div class="session-header-status">
          ${headerStatus}
        </div>
      </header>

      <section id="messages" class="messages" aria-label="Conversation history" data-messages data-session-id="${escapeHtml(session.id)}">
        ${turnsHtml}
      </section>

      <form id="prompt-form" class="composer" method="POST" action="/sessions/${encodeURIComponent(session.id)}/prompts" data-prompt-form>
        ${errorBannerHtml}
        <label class="sr-only" for="prompt-input">Prompt</label>
        <div class="composer-row">
          <textarea id="prompt-input" class="composer-input" name="prompt" rows="3" placeholder="Send a prompt..."></textarea>
          <button type="submit" class="btn btn-primary composer-submit">Send</button>
        </div>
      </form>
    </div>
  `;

  return renderLayout({
    title: session.title,
    nonce: options.nonce,
    sessions: options.sessions,
    activeSessionId: session.id,
    mainHtml,
  });
}

export function renderErrorPage(options: {
  status: number;
  title: string;
  message: string;
  nonce: string;
  sessions?: readonly SessionSummary[];
}): string {
  const mainHtml = `
    <div class="error-container card">
      <h1 class="page-title">${options.status} · ${escapeHtml(options.title)}</h1>
      <p class="error-message">${escapeHtml(options.message)}</p>
      <p><a class="btn btn-secondary" href="/">Back to Sessions</a></p>
    </div>
  `;

  return renderLayout({
    title: `${options.status} ${options.title}`,
    nonce: options.nonce,
    sessions: options.sessions ?? [],
    mainHtml,
  });
}
