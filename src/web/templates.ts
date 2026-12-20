import type {
  AuthMode,
  AuthenticatedSession,
  GitHubProfile,
  MemberRecord,
} from "../identity/index.ts";
import { defaultRedactor, type Redactor } from "../redaction/index.ts";
import type {
  PullRequestRecord,
  RunSnapshot,
  SessionArtifactEntry,
  SessionSnapshot,
  SessionSortDir,
  SessionSortField,
  SessionSummary,
  TurnSnapshot,
} from "../sessions/index.ts";
import { escapeHtml, renderSafeMarkdown, sanitizeLinkUrl } from "./markdown.ts";
import { encodeArtifactPathForUrl } from "./viewer.ts";

const THEME_BOOTSTRAP_JS = `(function(){var k="archon-lite-theme";var p="system";try{var s=window.localStorage.getItem(k);if(s==="light"||s==="dark"||s==="system"){p=s;}}catch(_){}var r=p;if(p==="system"){var d=typeof window.matchMedia==="function"&&window.matchMedia("(prefers-color-scheme: dark)").matches;r=d?"dark":"light";}var el=document.documentElement;el.dataset.themePref=p;el.dataset.theme=r;})();`;

function renderThemeSwitcher(): string {
  return `<div class="theme-switcher" role="group" aria-label="Theme" data-theme-switcher>
          <span class="theme-label">Theme</span>
          <div class="theme-options">
            <button type="button" class="theme-btn" data-theme-option="system" aria-pressed="false">System</button>
            <button type="button" class="theme-btn" data-theme-option="light" aria-pressed="false">Light</button>
            <button type="button" class="theme-btn" data-theme-option="dark" aria-pressed="false">Dark</button>
          </div>
        </div>`;
}

function sanitizeAvatarUrl(url: string | undefined): string | null {
  if (!url) {
    return null;
  }
  const safe = sanitizeLinkUrl(url);
  if (safe === null) {
    return null;
  }
  try {
    const parsed = new URL(safe);
    if (parsed.protocol === "https:" && parsed.hostname === "avatars.githubusercontent.com") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function renderAvatarElement(
  login: string,
  avatarUrl: string | undefined,
  className: string,
): string {
  const safeUrl = sanitizeAvatarUrl(avatarUrl);
  if (safeUrl !== null) {
    return `<img class="${className} avatar-img" src="${escapeHtml(safeUrl)}" alt="" width="24" height="24" loading="lazy" aria-hidden="true">`;
  }
  const initial = (login.trim()[0] ?? "?").toUpperCase();
  return `<span class="${className}" aria-hidden="true">${escapeHtml(initial)}</span>`;
}

function renderSidebarFooter(auth?: AuthenticatedSession): string {
  if (!auth) {
    return `<div class="sidebar-footer">${renderThemeSwitcher()}</div>`;
  }
  return `<div class="sidebar-footer">
        <details class="avatar-menu" data-avatar-menu open>
          <summary class="avatar-menu-trigger">
            ${renderAvatarElement(auth.member.login, auth.member.avatarUrl, "avatar-badge")}
            <span class="avatar-login" data-current-login>${escapeHtml(auth.member.login)}</span>
          </summary>
          <div class="avatar-menu-body">
            ${renderThemeSwitcher()}
            <form class="logout-form" method="POST" action="/logout" data-logout-form>
              <input type="hidden" name="csrfToken" value="${escapeHtml(auth.csrfToken)}">
              <button type="submit" class="btn btn-secondary btn-block btn-sm" data-logout-button>Sign out</button>
            </form>
          </div>
        </details>
      </div>`;
}

function renderLayout(options: {
  title: string;
  nonce: string;
  sessions: readonly SessionSummary[];
  activeSessionId?: string;
  auth?: AuthenticatedSession;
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
      ${renderSidebarFooter(options.auth)}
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

export function renderLoginPage(options: {
  nonce: string;
  authMode: AuthMode;
  standinProfiles?: readonly GitHubProfile[];
  notAdmitted?: boolean;
}): string {
  const bodyContent = options.notAdmitted
    ? `<div class="login-card card" data-not-admitted-view>
        <p class="not-admitted-message" role="alert" data-not-admitted-message>not admitted</p>
        <div class="login-theme-wrap">${renderThemeSwitcher()}</div>
      </div>`
    : options.authMode === "standin"
      ? `<div class="login-card card" data-login-view>
          <h1 class="page-title">Archon-Lite</h1>
          <form class="login-form" method="POST" action="/auth/standin" data-standin-login-form>
            <label class="login-label" for="standin-account">GitHub account (stand-in)</label>
            <select id="standin-account" class="text-input" name="account" data-standin-account>
              ${(options.standinProfiles ?? [])
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.githubId)}">${escapeHtml(p.login)} (${escapeHtml(p.githubId)})</option>`,
                )
                .join("")}
            </select>
            <button type="submit" class="btn btn-primary btn-block" data-github-signin>Sign in with GitHub</button>
          </form>
          <div class="login-theme-wrap">${renderThemeSwitcher()}</div>
        </div>`
      : `<div class="login-card card" data-login-view data-device-login>
          <h1 class="page-title">Archon-Lite</h1>
          <button type="button" class="btn btn-primary btn-block" data-github-signin data-device-start>Sign in with GitHub</button>
          <div class="device-flow-panel" data-device-panel hidden>
            <p class="device-flow-instructions">Open GitHub and enter this code to authorize:</p>
            <div class="device-code-row">
              <code class="device-user-code" data-device-user-code></code>
              <button type="button" class="btn btn-secondary btn-sm" data-device-copy-code>Copy code</button>
            </div>
            <a class="btn btn-secondary btn-block" href="https://github.com/login/device" target="_blank" rel="noopener noreferrer" data-device-verify-link>Open GitHub verification</a>
            <p class="device-flow-status" role="status" data-device-status>Waiting for authorization...</p>
          </div>
          <p class="not-admitted-message" role="alert" data-device-error hidden></p>
          <div class="login-theme-wrap">${renderThemeSwitcher()}</div>
        </div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${options.notAdmitted ? "Not Admitted" : "Sign in"} · Archon-Lite</title>
  <script nonce="${escapeHtml(options.nonce)}">${THEME_BOOTSTRAP_JS}</script>
  <link rel="stylesheet" href="/assets/styles.css">
  <script src="/assets/app.js" defer></script>
</head>
<body>
  <main class="login-shell">
    ${bodyContent}
  </main>
</body>
</html>`;
}

export interface HomeFilterState {
  readonly creator: string;
  readonly participant: string;
  readonly sort: SessionSortField;
  readonly dir: SessionSortDir;
}

function buildHomeQueryUrl(params: Partial<HomeFilterState>): string {
  const qs = new URLSearchParams();
  if (params.creator) {
    qs.set("creator", params.creator);
  }
  if (params.participant) {
    qs.set("participant", params.participant);
  }
  if (params.sort) {
    qs.set("sort", params.sort);
  }
  if (params.dir) {
    qs.set("dir", params.dir);
  }
  const encoded = qs.toString();
  return encoded.length > 0 ? `/?${encoded}` : "/";
}

function formatActivityTime(iso: string): string {
  const trimmed = iso.trim();
  if (trimmed.length >= 19) {
    return `${trimmed.slice(0, 10)} ${trimmed.slice(11, 19)} UTC`;
  }
  return trimmed;
}

export type WorstPrDotColor = "red" | "yellow" | "green" | "purple" | "gray";

export function computeWorstPrState(prs: readonly PullRequestRecord[]): {
  status: string;
  color: WorstPrDotColor;
} {
  if (prs.some((pr) => pr.status === "ci_failed")) {
    return { status: "ci_failed", color: "red" };
  }
  if (prs.some((pr) => pr.status === "changes_requested")) {
    return { status: "changes_requested", color: "red" };
  }
  if (prs.some((pr) => pr.status === "open")) {
    return { status: "open", color: "yellow" };
  }
  if (prs.some((pr) => pr.status === "approved")) {
    return { status: "approved", color: "green" };
  }
  if (prs.some((pr) => pr.status === "merged")) {
    return { status: "merged", color: "purple" };
  }
  return { status: "closed", color: "gray" };
}

function renderHomePrMarks(prs: readonly PullRequestRecord[] | undefined): string {
  if (!prs || prs.length === 0) {
    return `<span class="session-pr-marks" data-session-pr-marks></span>`;
  }
  const marks = prs
    .map((pr) => {
      const label = pr.prNumber !== null ? `#${pr.prNumber}` : pr.branch;
      return `<span class="pr-mark pr-mark--${escapeHtml(pr.status)}" data-pr-mark="${escapeHtml(pr.intentId)}" data-pr-status="${escapeHtml(pr.status)}" title="${escapeHtml(`${pr.repo}${pr.prNumber !== null ? `#${pr.prNumber}` : ""}: ${pr.title} (${pr.status})`)}">${escapeHtml(label)} ${escapeHtml(pr.status)}</span>`;
    })
    .join("");
  return `<span class="session-pr-marks" data-session-pr-marks>${marks}</span>`;
}

function derivePrDisplayState(pr: PullRequestRecord): "draft" | "open" | "merged" | "closed" {
  if (pr.prState) {
    return pr.prState;
  }
  if (pr.status === "merged") {
    return "merged";
  }
  if (pr.status === "closed") {
    return "closed";
  }
  return "open";
}

function derivePrDisplayCi(pr: PullRequestRecord): "pending" | "passing" | "failing" | "none" {
  if (pr.ciStatus) {
    return pr.ciStatus;
  }
  if (pr.status === "ci_failed") {
    return "failing";
  }
  if (pr.status === "approved" || pr.status === "merged") {
    return "passing";
  }
  if (pr.status === "closed") {
    return "none";
  }
  return "pending";
}

function renderPrDropdown(prs: readonly PullRequestRecord[]): string {
  const count = prs.length;
  const worst = computeWorstPrState(prs);
  const itemsHtml = prs
    .map((pr) => {
      const refLabel = pr.prNumber !== null ? `${pr.repo}#${pr.prNumber}` : `${pr.repo} (${pr.branch})`;
      const prState = derivePrDisplayState(pr);
      const ciStatus = derivePrDisplayCi(pr);
      const authorLabel = pr.createdByLogin ?? pr.createdByGithubId;
      const safeHref = pr.url !== null ? sanitizeLinkUrl(pr.url) : null;
      const openLink =
        safeHref !== null
          ? `<a class="btn btn-secondary btn-sm pr-open-link" href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" data-pr-link="${escapeHtml(pr.intentId)}">Open</a>`
          : "";
      return `<li class="pr-item" data-pr-item="${escapeHtml(pr.intentId)}" data-pr-status="${escapeHtml(pr.status)}">
        <div class="pr-item-main">
          <span class="pr-item-ref">${escapeHtml(refLabel)}</span>
          <span class="pr-badge pr-badge--${escapeHtml(pr.status)}" data-pr-badge="${escapeHtml(pr.intentId)}">${escapeHtml(pr.status)}</span>
        </div>
        <div class="pr-item-title">${escapeHtml(pr.title)}</div>
        <div class="pr-item-meta">
          <span class="pr-state-badge pr-state-badge--${escapeHtml(prState)}" data-pr-state="${escapeHtml(pr.intentId)}">${escapeHtml(prState)}</span>
          <span class="pr-ci-badge pr-ci-badge--${escapeHtml(ciStatus)}" data-pr-ci="${escapeHtml(pr.intentId)}">CI: ${escapeHtml(ciStatus)}</span>
        </div>
        <div class="pr-item-footer">
          <span class="pr-item-author" data-pr-author="${escapeHtml(pr.intentId)}">by ${escapeHtml(authorLabel)}</span>
          ${openLink}
        </div>
      </li>`;
    })
    .join("");

  return `<details class="pr-dropdown" data-pr-dropdown${count === 0 ? " hidden" : ""}>
    <summary class="btn btn-secondary btn-sm pr-dropdown-trigger" data-pr-dropdown-trigger>
      <span class="pr-dot pr-dot--${escapeHtml(worst.color)}" data-pr-worst-dot data-pr-worst-state="${escapeHtml(worst.status)}" data-pr-dot-color="${escapeHtml(worst.color)}" aria-hidden="true"></span>
      <span data-pr-dropdown-label>PRs (${count})</span>
    </summary>
    <div class="pr-dropdown-menu" data-pr-dropdown-menu>
      <ul class="pr-list" data-pr-list>${itemsHtml}</ul>
    </div>
  </details>`;
}

interface ArtifactTreeNode {
  readonly name: string;
  readonly dirs: Map<string, ArtifactTreeNode>;
  readonly files: SessionArtifactEntry[];
}

function renderArtifactTreeNodes(
  sessionId: string,
  node: ArtifactTreeNode,
): string {
  const encodedSession = encodeURIComponent(sessionId);
  const parts: string[] = [];

  const sortedDirs = [...node.dirs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [dirName, child] of sortedDirs) {
    parts.push(
      `<li class="file-tree-folder"><details open><summary class="file-tree-dir-name">${escapeHtml(dirName)}/</summary><ul class="file-tree-list">${renderArtifactTreeNodes(sessionId, child)}</ul></details></li>`,
    );
  }

  const sortedFiles = [...node.files].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const file of sortedFiles) {
    const hoverTitle = `Run: ${file.runId} · Author: ${file.authorLogin} · Modified: ${formatActivityTime(file.modifiedAt)}`;
    const metaAttrs = `title="${escapeHtml(hoverTitle)}" data-artifact-path="${escapeHtml(file.virtualPath)}" data-artifact-kind="${escapeHtml(file.kind)}" data-artifact-run="${escapeHtml(file.runId)}" data-artifact-author="${escapeHtml(file.authorLogin)}" data-artifact-mtime="${escapeHtml(file.modifiedAt)}"`;
    if (file.viewable) {
      const href = `/sessions/${encodedSession}/files/${encodeArtifactPathForUrl(file.virtualPath)}`;
      parts.push(
        `<li class="file-tree-item"><a class="file-tree-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-artifact-link="${escapeHtml(file.virtualPath)}" ${metaAttrs}>${escapeHtml(file.name)}</a></li>`,
      );
    } else {
      parts.push(
        `<li class="file-tree-item"><span class="file-tree-unlinked" data-artifact-unlinked="${escapeHtml(file.virtualPath)}" ${metaAttrs}>${escapeHtml(file.name)}</span></li>`,
      );
    }
  }

  return parts.join("");
}

function renderFilesTreeHtml(
  sessionId: string,
  artifacts: readonly SessionArtifactEntry[],
): string {
  if (artifacts.length === 0) {
    return `<p class="files-empty" data-files-empty>No session artifacts yet.</p>`;
  }

  const root: ArtifactTreeNode = { name: "", dirs: new Map(), files: [] };
  for (const entry of artifacts) {
    const segments = entry.virtualPath.split("/");
    let current = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      let next = current.dirs.get(seg);
      if (next === undefined) {
        next = { name: seg, dirs: new Map(), files: [] };
        current.dirs.set(seg, next);
      }
      current = next;
    }
    current.files.push(entry);
  }

  return `<ul class="file-tree-list file-tree-root" data-files-tree>${renderArtifactTreeNodes(sessionId, root)}</ul>`;
}

export function renderHomePage(options: {
  sessions: readonly SessionSummary[];
  sidebarSessions?: readonly SessionSummary[];
  members?: readonly MemberRecord[];
  filters?: HomeFilterState;
  nonce: string;
  auth?: AuthenticatedSession;
  redactor?: Redactor;
}): string {
  const filters: HomeFilterState = options.filters ?? {
    creator: "",
    participant: "",
    sort: "updated",
    dir: "desc",
  };
  const sidebarSessions = options.sidebarSessions ?? options.sessions;
  const members = options.members ?? [];
  const currentUserId = options.auth?.member.githubId ?? "";

  const memberOptions = (selectedId: string): string =>
    members
      .map(
        (m) =>
          `<option value="${escapeHtml(m.githubId)}"${m.githubId === selectedId ? " selected" : ""}>${escapeHtml(m.login)}</option>`,
      )
      .join("");

  const creatorMeHref = buildHomeQueryUrl({
    creator: currentUserId,
    participant: filters.participant,
    sort: filters.sort,
    dir: filters.dir,
  });
  const participantMeHref = buildHomeQueryUrl({
    creator: filters.creator,
    participant: currentUserId,
    sort: filters.sort,
    dir: filters.dir,
  });

  const filterBarHtml = `
      <form class="filter-bar card" method="GET" action="/" data-home-filters>
        <div class="filter-group">
          <label class="filter-label" for="filter-creator">Creator</label>
          <div class="filter-input-row">
            <select id="filter-creator" class="text-input filter-select" name="creator" data-filter-creator>
              <option value="">All creators</option>
              ${memberOptions(filters.creator)}
            </select>
            ${
              currentUserId
                ? `<a class="btn btn-secondary btn-sm${filters.creator === currentUserId ? " is-active" : ""}" href="${escapeHtml(creatorMeHref)}" data-filter-creator-me>Me</a>`
                : ""
            }
          </div>
        </div>
        <div class="filter-group">
          <label class="filter-label" for="filter-participant">Participant</label>
          <div class="filter-input-row">
            <select id="filter-participant" class="text-input filter-select" name="participant" data-filter-participant>
              <option value="">All participants</option>
              ${memberOptions(filters.participant)}
            </select>
            ${
              currentUserId
                ? `<a class="btn btn-secondary btn-sm${filters.participant === currentUserId ? " is-active" : ""}" href="${escapeHtml(participantMeHref)}" data-filter-participant-me>Me</a>`
                : ""
            }
          </div>
        </div>
        <div class="filter-group">
          <label class="filter-label" for="filter-sort">Sort by</label>
          <select id="filter-sort" class="text-input filter-select" name="sort" data-filter-sort>
            <option value="updated"${filters.sort === "updated" ? " selected" : ""}>Last activity</option>
            <option value="created"${filters.sort === "created" ? " selected" : ""}>Created</option>
            <option value="title"${filters.sort === "title" ? " selected" : ""}>Title</option>
          </select>
        </div>
        <div class="filter-group">
          <label class="filter-label" for="filter-dir">Order</label>
          <select id="filter-dir" class="text-input filter-select" name="dir" data-filter-dir>
            <option value="desc"${filters.dir === "desc" ? " selected" : ""}>Descending</option>
            <option value="asc"${filters.dir === "asc" ? " selected" : ""}>Ascending</option>
          </select>
        </div>
        <div class="filter-actions">
          <button type="submit" class="btn btn-primary btn-sm" data-filter-apply>Apply</button>
          <a class="btn btn-secondary btn-sm" href="/" data-filter-clear>Reset</a>
        </div>
      </form>`;

  const listHtml =
    options.sessions.length === 0
      ? `<div class="empty-state" data-empty-sessions><p>No matching sessions.</p></div>`
      : `<ul class="session-list" data-session-list>${options.sessions
          .map((session) => {
            const state = session.activeRunStatus ?? "idle";
            const statusPill = `<span class="status-pill status-pill--${escapeHtml(state)}" data-session-row-status>${escapeHtml(state)}</span>`;
            const participantBadges = session.participants
              .map((p) => {
                return `<span class="participant-chip" data-participant-id="${escapeHtml(p.githubId)}" title="${escapeHtml(p.login)}">${renderAvatarElement(p.login, p.avatarUrl, "participant-avatar")}<span class="participant-login">${escapeHtml(p.login)}</span></span>`;
              })
              .join("");
            const repoBadge =
              session.repository !== null
                ? `<span class="session-repo-badge" data-session-repo>${escapeHtml(session.repository)}</span>`
                : "";
            return `<li class="session-row" data-session-row="${escapeHtml(session.id)}">
              <a class="session-link" href="/sessions/${encodeURIComponent(session.id)}">
                <div class="session-row-main">
                  <span class="session-row-title">${escapeHtml(session.title)}${repoBadge}</span>
                  <div class="session-row-badges">
                    ${renderHomePrMarks(session.pullRequests)}
                    ${statusPill}
                  </div>
                </div>
                <div class="session-row-meta">
                  <span class="session-creator" data-session-creator="${escapeHtml(session.creatorId)}">Creator: <strong>${escapeHtml(session.creatorLogin)}</strong></span>
                  <span class="session-participants" data-session-participants>${participantBadges}</span>
                  <time class="session-updated" datetime="${escapeHtml(session.updatedAt)}" data-session-updated>${escapeHtml(formatActivityTime(session.updatedAt))}</time>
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
          <label class="sr-only" for="session-repository">Target repository (owner/repo)</label>
          <input id="session-repository" class="text-input" type="text" name="repository" placeholder="Target repo owner/repo (optional)" autocomplete="off" data-session-repository-input>
          <button type="submit" class="btn btn-primary">New session</button>
        </form>
      </section>

      ${filterBarHtml}

      <section class="sessions-section" aria-labelledby="sessions-list-heading" data-home-stream>
        <h2 id="sessions-list-heading" class="section-title">Shared sessions</h2>
        ${listHtml}
      </section>
    </div>
  `;

  return renderLayout({
    title: "Sessions",
    nonce: options.nonce,
    sessions: sidebarSessions,
    auth: options.auth,
    mainHtml,
  });
}

function canStopRun(status: RunSnapshot["status"]): boolean {
  return status === "running" || status === "waiting" || status === "blocked";
}

function renderRunControls(
  sessionId: string,
  run: RunSnapshot,
  currentUserId?: string,
): string {
  if (!currentUserId || currentUserId !== run.authorId) {
    return "";
  }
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

function renderRunQuestion(
  sessionId: string,
  run: RunSnapshot,
  redactor: Redactor,
  currentUserId?: string,
): string {
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRun = encodeURIComponent(run.id);
  const isWaitingQuestion =
    run.status === "waiting" &&
    run.waitingReason !== "pr" &&
    run.pendingQuestion !== undefined;
  const isWaitingPr = run.status === "waiting" && run.waitingReason === "pr";
  const questionText = isWaitingQuestion
    ? redactor.redactForDisplay(run.pendingQuestion!.prompt)
    : "";
  const isAuthor = Boolean(currentUserId && currentUserId === run.authorId);

  const answerControls = isAuthor
    ? `<form class="answer-form" method="POST" action="/sessions/${encodedSession}/runs/${encodedRun}/answer" data-run-action="answer" data-run-id="${escapeHtml(run.id)}">
      <label class="sr-only" for="answer-${escapeHtml(run.id)}">Answer</label>
      <input id="answer-${escapeHtml(run.id)}" class="text-input answer-input" type="text" name="answer" placeholder="Type your answer..." autocomplete="off" data-answer-input="${escapeHtml(run.id)}">
      <button type="submit" class="btn btn-primary btn-sm" data-answer-submit="${escapeHtml(run.id)}">Answer</button>
    </form>`
    : `<p class="run-question-readonly" data-run-question-readonly="${escapeHtml(run.id)}">Waiting for ${escapeHtml(run.authorLogin)} to answer.</p>`;

  return `<div class="run-question" data-run-question="${escapeHtml(run.id)}"${isWaitingQuestion ? "" : " hidden"}>
    <div class="run-question-label">Question from assistant</div>
    <p class="run-question-prompt" data-run-question-text="${escapeHtml(run.id)}">${escapeHtml(questionText)}</p>
    ${answerControls}
  </div>
  <div class="run-pr-waiting" data-run-pr-waiting="${escapeHtml(run.id)}"${isWaitingPr ? "" : " hidden"}>
    Waiting for pull request checks and review...
  </div>`;
}

function renderTurn(
  sessionId: string,
  turn: TurnSnapshot,
  runById: ReadonlyMap<string, RunSnapshot>,
  redactor: Redactor,
  currentUserId?: string,
): string {
  const safeContent = redactor.redactForDisplay(turn.content);

  if (turn.kind === "agent_note") {
    const bodyHtml = renderSafeMarkdown(safeContent);
    return `<article class="message message--agent-note" data-turn-id="${escapeHtml(turn.id)}" data-turn-kind="agent_note" data-author-id="${escapeHtml(turn.authorId)}"${turn.runId ? ` data-run-id="${escapeHtml(turn.runId)}"` : ""}>
    <div class="message-role message-role--agent-note"><span class="agent-note-badge">Agent note</span> on behalf of <strong>@${escapeHtml(turn.authorLogin)}</strong></div>
    <div class="message-body markdown-body" data-turn-content="${escapeHtml(turn.id)}">${bodyHtml}</div>
  </article>`;
  }

  const run = turn.runId !== undefined ? runById.get(turn.runId) : undefined;
  const isOwnTurn = Boolean(currentUserId && currentUserId === turn.authorId);
  const roleLabel =
    turn.role === "user"
      ? `${escapeHtml(turn.authorLogin)}${isOwnTurn ? " (You)" : ""}`
      : `Assistant · for ${escapeHtml(turn.authorLogin)}`;
  const bodyHtml =
    turn.role === "assistant"
      ? renderSafeMarkdown(safeContent)
      : `<p>${escapeHtml(safeContent).replace(/\r?\n/g, "<br>")}</p>`;

  const showError =
    run !== undefined &&
    (run.status === "failed" || run.status === "blocked") &&
    Boolean(run.errorMessage);
  const safeError = showError ? redactor.redactForDisplay(run.errorMessage!) : "";

  const runFooter =
    turn.role === "assistant" && run !== undefined
      ? `<div class="run-meta" data-run-meta="${escapeHtml(run.id)}" data-author-id="${escapeHtml(run.authorId)}" data-author-login="${escapeHtml(run.authorLogin)}">
          <div class="run-meta-row">
            <span class="status-pill status-pill--${escapeHtml(run.status)}" data-run-badge="${escapeHtml(run.id)}">${escapeHtml(run.status)}</span>
            <div class="run-controls" data-run-controls="${escapeHtml(run.id)}">${renderRunControls(sessionId, run, currentUserId)}</div>
          </div>
          ${renderRunQuestion(sessionId, run, redactor, currentUserId)}
          ${
            showError
              ? `<div class="run-error" role="alert" data-run-error="${escapeHtml(run.id)}">${escapeHtml(safeError)}</div>`
              : `<div class="run-error" role="alert" data-run-error="${escapeHtml(run.id)}" hidden></div>`
          }
        </div>`
      : "";

  return `<article class="message message--${turn.role}" data-turn-id="${escapeHtml(turn.id)}" data-turn-kind="${escapeHtml(turn.kind ?? "message")}" data-author-id="${escapeHtml(turn.authorId)}"${turn.runId ? ` data-run-id="${escapeHtml(turn.runId)}"` : ""}>
    <div class="message-role">${roleLabel}</div>
    <div class="message-body markdown-body" data-turn-content="${escapeHtml(turn.id)}">${bodyHtml}</div>
    ${runFooter}
  </article>`;
}

export function renderSessionPage(options: {
  session: SessionSnapshot;
  sessions: readonly SessionSummary[];
  artifacts?: readonly SessionArtifactEntry[];
  nonce: string;
  auth?: AuthenticatedSession;
  errorMessage?: string;
  redactor?: Redactor;
}): string {
  const { session } = options;
  const artifacts = options.artifacts ?? [];
  const pullRequests = session.pullRequests ?? [];
  const redactor = options.redactor ?? defaultRedactor;
  const currentUserId = options.auth?.member.githubId ?? "";
  const isTurnHolder = currentUserId.length > 0 && currentUserId === session.turnHolderId;
  const runById = new Map<string, RunSnapshot>(session.runs.map((run) => [run.id, run]));

  const latestRun = session.runs.at(-1);
  const headerStatus = latestRun
    ? `<span class="status-pill status-pill--${escapeHtml(latestRun.status)}" data-session-status>${escapeHtml(latestRun.status)}</span>`
    : `<span class="status-pill status-pill--idle" data-session-status>idle</span>`;

  const turnsHtml =
    session.turns.length === 0
      ? `<p class="empty-conversation" data-empty-conversation>Submit a prompt below to start streaming a response.</p>`
      : session.turns
          .map((turn) => renderTurn(session.id, turn, runById, redactor, currentUserId))
          .join("\n");

  const safeErrorMessage = options.errorMessage
    ? redactor.redactForDisplay(options.errorMessage)
    : undefined;
  const errorBannerHtml = safeErrorMessage
    ? `<div class="form-error" role="alert" data-form-error>${escapeHtml(safeErrorMessage)}</div>`
    : `<div class="form-error" role="alert" data-form-error hidden></div>`;

  const claimTurnFormHtml = `<form class="inline-action-form" method="POST" action="/sessions/${encodeURIComponent(session.id)}/turn/claim" data-claim-turn-form${isTurnHolder ? " hidden" : ""}>
          <button type="submit" class="btn btn-secondary btn-sm" data-claim-turn-button>Claim turn</button>
        </form>`;

  const mainHtml = `
    <div class="session-workspace">
      <div class="session-container">
        <header class="session-header">
          <div class="session-header-info">
            <h1 class="session-title">${escapeHtml(session.title)}</h1>
            <div class="session-header-sub">
              <code class="session-id">${escapeHtml(session.id)}</code>
              ${session.repository !== null ? `<span class="session-repo-badge" data-session-repo>${escapeHtml(session.repository)}</span>` : ""}
            </div>
          </div>
          <div class="session-header-status">
            ${renderPrDropdown(pullRequests)}
            <button type="button" class="btn btn-secondary btn-sm" data-files-toggle aria-controls="files-panel" aria-expanded="false">Files (<span data-files-count>${artifacts.length}</span>)</button>
            <div class="turn-bar" data-turn-bar>
              <span class="turn-holder-label">Turn: <strong data-turn-holder-login>${escapeHtml(session.turnHolderLogin)}</strong></span>
              ${claimTurnFormHtml}
            </div>
            ${headerStatus}
          </div>
        </header>

        <section id="messages" class="messages" aria-label="Conversation history" data-messages data-session-id="${escapeHtml(session.id)}" data-current-user-id="${escapeHtml(currentUserId)}" data-turn-holder-id="${escapeHtml(session.turnHolderId)}">
          ${turnsHtml}
        </section>

        <form id="prompt-form" class="composer" method="POST" action="/sessions/${encodeURIComponent(session.id)}/prompts" data-prompt-form>
          ${errorBannerHtml}
          <div class="turn-lock-notice" data-turn-lock-notice${isTurnHolder ? " hidden" : ""}>
            ${escapeHtml(session.turnHolderLogin)} currently holds the turn. Click <strong>Claim turn</strong> to submit prompts.
          </div>
          <label class="sr-only" for="prompt-input">Prompt</label>
          <div class="composer-row">
            <textarea id="prompt-input" class="composer-input" name="prompt" rows="3" placeholder="${isTurnHolder ? "Send a prompt..." : "Claim turn to submit a prompt..."}"${isTurnHolder ? "" : " disabled"}></textarea>
            <button type="submit" class="btn btn-primary composer-submit"${isTurnHolder ? "" : " disabled"}>Send</button>
          </div>
        </form>
      </div>

      <aside id="files-panel" class="files-panel" aria-label="Session artifacts" data-files-panel hidden>
        <div class="files-panel-header">
          <h2 class="files-panel-title">Files</h2>
          <button type="button" class="icon-btn" data-files-toggle aria-controls="files-panel" aria-expanded="false" aria-label="Close files panel">×</button>
        </div>
        <div class="files-panel-body" data-files-panel-body>
          ${renderFilesTreeHtml(session.id, artifacts)}
        </div>
      </aside>
    </div>
  `;

  return renderLayout({
    title: session.title,
    nonce: options.nonce,
    sessions: options.sessions,
    activeSessionId: session.id,
    auth: options.auth,
    mainHtml,
  });
}

export function renderErrorPage(options: {
  status: number;
  title: string;
  message: string;
  nonce: string;
  sessions?: readonly SessionSummary[];
  auth?: AuthenticatedSession;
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
    auth: options.auth,
    mainHtml,
  });
}
