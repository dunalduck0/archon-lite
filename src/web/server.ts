import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { identityFromEnvironment, type Identity, type Member } from '../identity/identity.js';
import {
  listLimit, maxTitleLength, Sessions, SessionsError, sessionsFromEnvironment,
  type ListQuery, type Message, type Person, type SessionDetail, type SessionsErrorCode, type SessionSummary
} from '../sessions/sessions.js';
import { siteScript } from './site-script.js';

const headers = {
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self' https://avatars.githubusercontent.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; script-src 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store'
};

const sessionCookie = '__Host-archon_session';
const signInCookie = '__Host-archon_signin';

const githubMark = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.64-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02A9.6 9.6 0 0 1 12 6.99c.85 0 1.7.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.86v2.59c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg>';

function escape(value: string): string {
  return value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

const themeControl = `<label class="theme">Theme
<select data-theme-choice><option value="system" selected>System</option><option value="light">Light</option><option value="dark">Dark</option></select>
</label>`;

type LayoutOptions = { railBottom?: string; head?: string; breadcrumb?: string | undefined; wide?: boolean };

function layout(main: string, options: LayoutOptions = {}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
${options.head ?? ''}<title>Archon-Lite</title>
<script src="/assets/site.js"></script>
<link rel="stylesheet" href="/assets/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="shell">
<aside class="sidebar">
<input class="sidebar-toggle" type="checkbox" id="sidebar-toggle" aria-label="Toggle sidebar">
<label class="sidebar-label" for="sidebar-toggle"><span class="toggle" aria-hidden="true">☰</span><span class="brand">Archon<span>Lite</span></span></label>
<div class="rail"><div class="rail-title">Workspace</div><p>Sessions</p>${options.railBottom ?? '<div class="rail-bottom">Self-hosted coding agent</div>'}</div>
</aside>
<main id="main">
<div class="breadcrumb">Workspace <span aria-hidden="true">/</span> ${options.breadcrumb ?? 'Sessions'}</div>
<section class="${options.wide ? 'content' : 'welcome'}" aria-labelledby="title">
${main}
${options.railBottom ? '' : themeControl}
</section>
<footer>Archon-Lite <span aria-hidden="true">·</span> Private workspace</footer>
</main>
</div>
</body>
</html>`;
}

const signInLink = `<a class="sign-in" href="/auth/github">${githubMark}Sign in with GitHub</a>`;

const signedOutPage = layout(`<div class="mark" aria-hidden="true">A<span>.</span></div>
<p class="eyebrow">YOUR SHARED CODING WORKSPACE</p>
<h1 id="title">Sessions</h1>
<p class="description">A shared place to work with coding agents and return to what happened.</p>
${signInLink}
<p class="hint">Sign in to access this workspace.</p>`);

const notAdmittedPage = layout(`<h1 id="title">Not admitted</h1>`);

const signInFailedPage = layout(`<h1 id="title">Sign-in did not complete</h1>
<p class="description">GitHub did not confirm a sign-in. You can try again.</p>
${signInLink}`);

function devicePage(userCode: string, verificationUri: string, refreshSeconds: number, flow: string): string {
  return layout(`<h1 id="title">Confirm on GitHub</h1>
<p class="description">Open GitHub and enter this code to sign in.</p>
<p><code class="user-code" data-device-code data-flow="${flow}" data-refresh-seconds="${refreshSeconds}" tabindex="0">${escape(userCode)}</code></p>
<button type="button" data-copy-code>Copy code</button>
<a class="sign-in" data-open-github href="${escape(verificationUri)}" target="_blank" rel="noopener noreferrer">${githubMark}Open GitHub</a>
<p class="hint" data-copy-status role="status" aria-live="polite">You can also select the code and copy it manually.</p>
<p class="hint">This page checks GitHub every few seconds and continues after you approve.</p>`, { head: `<noscript><meta http-equiv="refresh" content="${refreshSeconds}"></noscript>\n` });
}

function accountMenu(member: Member, signOutToken: string): string {
  const login = escape(member.login ?? String(member.githubId));
  const avatar = `https://avatars.githubusercontent.com/u/${member.githubId}?s=64&amp;v=4`;
  return `<details class="account">
<summary><img src="${avatar}" alt="" width="28" height="28"><span>${login}</span></summary>
<div class="menu"><p>Signed in as <strong>${login}</strong></p>
${themeControl}
<form method="post" action="/auth/sign-out"><input type="hidden" name="csrf" value="${escape(signOutToken)}"><button type="submit">Sign out</button></form></div>
</details>`;
}

/** What every signed-in page needs: the member, their account menu and the token Sessions forms carry. */
type Viewer = { member: Member; account: string; formToken: string };

function signedInPage(viewer: Viewer, main: string, breadcrumb?: string): string {
  return layout(main, { railBottom: viewer.account, wide: true, breadcrumb });
}

function name(person: Person): string {
  return escape(person.login ?? `#${person.githubId}`);
}

function avatar(person: Person): string {
  return `<img src="https://avatars.githubusercontent.com/u/${person.githubId}?s=40&amp;v=4" alt="${name(person)}" title="${name(person)}" width="20" height="20">`;
}

function time(date: Date): string {
  const iso = date.toISOString();
  return `<time datetime="${iso}">${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC</time>`;
}

const sessionStates = { queued: 'Queued', idle: 'Idle' } as const;
const runStates = { queued: 'Queued', running: 'Running', waiting: 'Waiting', stopped: 'Stopped', blocked: 'Blocked', finished: 'Finished' } as const;

function hiddenFields(viewer: Viewer): string {
  return `<input type="hidden" name="csrf" value="${escape(viewer.formToken)}"><input type="hidden" name="request" value="${randomUUID()}">`;
}

/** The home page's view: sort, order and filters, all read from and kept in the URL. */
type HomeView = { sort: ListQuery['sort']; order: ListQuery['order']; creator: string; participant: string };

const sortLabels = { activity: 'Last activity', created: 'Created', title: 'Title' } as const;
const orderLabels = { desc: 'Descending', asc: 'Ascending' } as const;

function options(choices: readonly (readonly [string, string])[], selected: string): string {
  return choices.map(([value, label]) =>
    `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`).join('');
}

/** The view as a query string for the app's own links, keeping only what differs from the default list at `/`. */
function viewQuery(view: HomeView): string {
  const query = new URLSearchParams();
  if (view.sort !== 'activity') query.set('sort', view.sort);
  if (view.order !== (view.sort === 'title' ? 'asc' : 'desc')) query.set('order', view.order);
  if (view.creator) query.set('creator', view.creator);
  if (view.participant) query.set('participant', view.participant);
  const text = query.toString();
  return text ? `?${text}` : '';
}

function sessionRow(session: SessionSummary, view: string): string {
  return `<li class="session-row">
<a class="session-link" href="/sessions/${session.id}${escape(view)}">${escape(session.title)}</a>
<span class="session-meta"><code>${escape(session.repository)}</code> <span aria-hidden="true">·</span> Created by ${name(session.creator)}</span>
<span class="participants" aria-label="Participants">${session.participants.map(avatar).join('')}</span>
<span class="state state-${session.state}">${sessionStates[session.state]}</span>
<span class="activity">${time(session.lastActivityAt)}</span>
</li>`;
}

function homePage(viewer: Viewer, view: HomeView, sessions: SessionSummary[], people: Person[]): string {
  const filtered = view.creator !== '' || view.participant !== '';
  const members: [string, string][] = [['', 'Anyone'], ['me', 'Me'], ...people.map((person): [string, string] => [String(person.githubId), person.login ?? `#${person.githubId}`])];
  // A member chosen by ID who is not listed stays selectable, so applying the form keeps the filter.
  const choices = (selected: string) => members.some(([value]) => value === selected) ? members : [...members, [selected, `#${selected}`] as const];
  const query = viewQuery(view);
  const list = sessions.length
    ? `<ul class="sessions">${sessions.map(session => sessionRow(session, query)).join('\n')}</ul>${sessions.length >= listLimit ? `<p class="hint">Showing the first ${listLimit} sessions.</p>` : ''}`
    : `<p class="empty">${filtered ? 'No sessions match these filters.' : 'No sessions yet.'}</p>`;
  return signedInPage(viewer, `<h1 id="title">Sessions</h1>
<form method="post" action="/sessions${escape(query)}" class="panel new-session" aria-labelledby="new-session">
<h2 id="new-session">New session</h2>
${hiddenFields(viewer)}
<label>Title <input name="title" required maxlength="${maxTitleLength}" autocomplete="off"></label>
<label>Repository <input name="repository" required placeholder="owner/name" autocomplete="off" spellcheck="false"></label>
<label>Task <textarea name="task" required rows="4"></textarea></label>
<button type="submit">Create session</button>
</form>
<form method="get" action="/" class="filters">
<label>Sort <select name="sort">${options(Object.entries(sortLabels), view.sort)}</select></label>
<label>Order <select name="order">${options(Object.entries(orderLabels), view.order)}</select></label>
<label>Creator <select name="creator">${options(choices(view.creator), view.creator)}</select></label>
<label>Participant <select name="participant">${options(choices(view.participant), view.participant)}</select></label>
<button type="submit">Apply</button>
</form>
${list}`);
}

function runBadge(message: Message): string {
  if (!message.run) return '';
  const { state, queuePosition } = message.run;
  const label = state === 'queued' && queuePosition !== null ? `Queued · ${queuePosition}` : runStates[state];
  return `<span class="state state-${state}">${label}</span>`;
}

function sessionPage(viewer: Viewer, session: SessionDetail, view: string): string {
  const history = session.messages.map(message => `<li class="message">
<div class="message-head">${avatar(message.author)}<strong>${name(message.author)}</strong>${time(message.createdAt)}${runBadge(message)}</div>
<div class="message-body">${escape(message.body)}</div>
</li>`).join('\n');
  const holder = name(session.turnHolder);
  const compose = session.turnHolder.githubId === viewer.member.githubId
    ? `<form method="post" action="/sessions/${session.id}/tasks${escape(view)}" class="panel task-form">
${hiddenFields(viewer)}
<label>Task <textarea name="task" required rows="4"></textarea></label>
<button type="submit">Queue task</button>
</form>`
    : `<p class="hint">Only the member holding the turn can submit tasks.</p>`;
  return signedInPage(viewer, `<h1 id="title">${escape(session.title)}</h1>
<p class="session-meta"><code>${escape(session.repository)}</code> <span aria-hidden="true">·</span> Created by ${name(session.creator)} <span aria-hidden="true">·</span> Last activity ${time(session.lastActivityAt)} <span class="state state-${session.state}">${sessionStates[session.state]}</span></p>
<p class="session-meta">${holder} holds the turn <span aria-hidden="true">·</span> <span class="participants" aria-label="Participants">${session.participants.map(avatar).join('')}</span></p>
<ol class="history">
${history}
</ol>
${compose}`, `<a href="/${escape(view)}">Sessions</a> <span aria-hidden="true">/</span> ${escape(session.title)}`);
}

function noticePage(viewer: Viewer, heading: string, message: string, back = '/'): string {
  return signedInPage(viewer, `<h1 id="title">${escape(heading)}</h1>
<p class="notice" role="alert">${escape(message)}</p>
<p><a href="${escape(back)}">${back.startsWith('/sessions/') ? 'Back to the session' : 'Back to sessions'}</a></p>`);
}

const css = `:root{color-scheme:light dark;--bg:#f8f9fb;--panel:#fff;--rail:#f0f2f5;--text:#1d2430;--muted:#515e71;--border:#dce1e8;--accent:#2563eb;--button:#202a3a;--button-text:#fff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}a{color:inherit}.shell{display:flex;min-height:100vh}.sidebar{width:240px;flex:0 0 240px;background:var(--rail);border-right:1px solid var(--border)}.sign-in:focus-visible,.skip:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.toggle{font-size:20px}.brand{font-weight:700;letter-spacing:-.025em}.brand span{color:var(--muted);font-weight:500}.rail{padding:20px 18px;display:flex;flex-direction:column;min-height:calc(100vh - 64px)}.rail-title{font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.08em}.rail p{margin:8px 0;padding:8px 10px;border-radius:6px;background:var(--panel);font-weight:600}.rail-bottom{margin-top:auto;color:var(--muted);font-size:12px}main{min-width:0;flex:1;display:flex;flex-direction:column;padding:0 34px}.breadcrumb{height:64px;display:flex;gap:10px;align-items:center;border-bottom:1px solid var(--border);color:var(--muted);font-size:13px}.welcome{margin:auto;max-width:520px;text-align:center;padding:48px 0}.mark{display:flex;align-items:center;justify-content:center;width:60px;height:60px;margin:0 auto 28px;border:1px solid var(--border);border-radius:16px;background:var(--panel);font:700 30px/1 ui-monospace,monospace;letter-spacing:-.15em}.mark span{display:inline;color:var(--accent)}.eyebrow{color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.13em}h1{font-size:38px;line-height:1.15;margin:12px 0 18px;letter-spacing:-.035em}.description{margin:0 auto 30px;color:var(--muted);max-width:350px}.sign-in{display:inline-flex;align-items:center;justify-content:center;gap:10px;padding:11px 18px;background:var(--button);color:var(--button-text);border-radius:8px;font-weight:650;text-decoration:none}.sign-in:hover{filter:brightness(1.18)}.sign-in svg{width:20px;height:20px;fill:currentColor}.hint{margin-top:14px;color:var(--muted);font-size:13px}footer{text-align:center;color:var(--muted);font-size:12px;padding:18px 0}.skip{position:absolute;left:12px;top:-60px;z-index:1;padding:8px;background:var(--panel)}.skip:focus{top:8px}
.sidebar-toggle{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}.sidebar-label{list-style:none;display:flex;gap:12px;align-items:center;height:64px;padding:0 20px;cursor:pointer;white-space:nowrap}.sidebar-toggle:focus-visible+.sidebar-label{outline:3px solid var(--accent);outline-offset:-3px}.sidebar-toggle:checked~.rail{display:none}.sidebar-toggle:checked~.sidebar-label .brand{display:none}.sidebar:has(.sidebar-toggle:checked){width:62px;flex-basis:62px}
@media (max-width:650px){.shell{flex-direction:column}.sidebar{width:auto;flex-basis:auto;border-right:0}.sidebar .brand{display:none}.sidebar-label{height:56px}.rail{display:none;min-height:0}.sidebar-toggle:checked~.rail{display:flex;position:static;width:auto;padding:12px 18px;border-bottom:1px solid var(--border)}.rail-bottom{margin-top:12px}.sidebar:has(.sidebar-toggle:checked){width:auto;flex-basis:auto}main{padding:0 18px}h1{font-size:32px}.welcome{padding:36px 0}}
@media (prefers-color-scheme: dark){:root:not([data-theme=light]):not([data-theme=dark]){color-scheme:dark;--bg:#161a20;--panel:#202630;--rail:#11151b;--text:#eef2f8;--muted:#a6b2c3;--border:#303a49;--accent:#80aaff;--button:#e5ebf5;--button-text:#172031}}
:root[data-theme=dark]{color-scheme:dark;--bg:#161a20;--panel:#202630;--rail:#11151b;--text:#eef2f8;--muted:#a6b2c3;--border:#303a49;--accent:#80aaff;--button:#e5ebf5;--button-text:#172031}
:root[data-theme=light]{color-scheme:light}
.account{margin-top:auto;position:relative}.account summary{display:flex;gap:10px;align-items:center;padding:8px 10px;border-radius:6px;cursor:pointer;list-style:none;font-weight:600}.account summary::-webkit-details-marker{display:none}.account summary:hover,.account[open] summary{background:var(--panel)}.account summary:focus-visible,.account button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}.account img{border-radius:50%;background:var(--border)}.menu{position:absolute;bottom:calc(100% + 6px);left:0;right:0;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--panel)}.menu p{margin:0 0 8px;padding:0;background:none;font-weight:400;font-size:13px;color:var(--muted)}.menu strong{color:var(--text)}.menu button{width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text);font:inherit;font-weight:600;cursor:pointer}.menu button:hover{background:var(--rail)}.user-code{display:inline-block;margin:0 0 24px;padding:10px 16px;border:1px solid var(--border);border-radius:8px;background:var(--panel);font:700 26px/1.2 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.12em}
.theme{display:flex;gap:8px;align-items:center;justify-content:center;margin:16px 0;color:var(--muted);font-size:13px}.theme select,[data-copy-code]{padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--panel);color:var(--text);font:inherit;cursor:pointer}.theme select:focus-visible,[data-copy-code]:focus-visible{outline:3px solid var(--accent);outline-offset:2px}.menu .theme{justify-content:space-between}.menu .theme select{min-width:0}[data-copy-code]{margin:0 8px 8px 0}
.content{width:100%;max-width:960px;margin:0 auto;padding:32px 0 48px}.content h1{font-size:30px;margin:0 0 20px;overflow-wrap:anywhere}.breadcrumb a{text-decoration:none}.breadcrumb a:hover{text-decoration:underline}.content h2{font-size:16px;margin:0 0 12px}.panel{display:grid;gap:12px;margin:0 0 24px;padding:16px;border:1px solid var(--border);border-radius:10px;background:var(--panel)}.panel label{display:grid;gap:4px;font-size:13px;font-weight:600;color:var(--muted)}.content input,.content textarea,.content select,.content button{font:inherit;color:var(--text);border:1px solid var(--border);border-radius:6px;background:var(--bg);padding:7px 10px}.content textarea{resize:vertical;min-height:90px}.content button{justify-self:start;background:var(--button);color:var(--button-text);border-color:var(--button);font-weight:650;cursor:pointer}.content :is(input,textarea,select,button,a):focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.filters{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin:0 0 16px}.filters label{display:grid;gap:4px;font-size:12px;font-weight:600;color:var(--muted)}.sessions,.history{list-style:none;margin:0;padding:0}.session-row{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:4px 14px;align-items:center;padding:12px 14px;border:1px solid var(--border);border-radius:8px;background:var(--panel);margin:0 0 8px}.session-row:hover{border-color:var(--accent)}.session-link{font-weight:650;text-decoration:none;overflow-wrap:anywhere}.session-link::after{content:"";position:absolute;inset:0;border-radius:8px}.session-row .session-meta{grid-column:1;color:var(--muted);font-size:13px}.session-row .participants{grid-row:1/3;grid-column:2}.session-row .state{grid-row:1;grid-column:3;justify-self:end}.session-row .activity{grid-row:2;grid-column:3;color:var(--muted);font-size:12px}.participants{display:inline-flex;gap:2px;vertical-align:middle}.participants img,.message-head img{border-radius:50%;background:var(--border)}
.session-meta{color:var(--muted);font-size:13px;margin:0 0 8px;overflow-wrap:anywhere}.state{display:inline-block;padding:1px 8px;border:1px solid var(--border);border-radius:999px;font-size:12px;font-weight:600;color:var(--muted);white-space:nowrap}.state-queued{color:var(--accent);border-color:var(--accent)}.history{margin:20px 0}.message{padding:12px 0;border-top:1px solid var(--border)}.message-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:13px;color:var(--muted)}.message-head strong{color:var(--text)}.message-body{margin:8px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}.empty,.notice{color:var(--muted)}.notice{padding:12px 14px;border:1px solid var(--border);border-radius:8px;background:var(--panel)}
@media (max-width:650px){.content{padding:20px 0 32px}.session-row{grid-template-columns:minmax(0,1fr) auto}.session-row .participants{grid-row:3;grid-column:1}.session-row .state{grid-column:2}.session-row .activity{grid-column:2}}`;

function send(response: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8', cookies: string[] = []) {
  response.writeHead(status, { ...headers, 'Content-Type': type, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  response.end(body);
}

function html(response: ServerResponse, status: number, body: string, cookies: string[] = []) {
  send(response, status, body, 'text/html; charset=utf-8', cookies);
}

function redirect(response: ServerResponse, location: string, cookies: string[] = []) {
  response.writeHead(303, { ...headers, Location: location, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  response.end();
}

function setCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function clearCookie(name: string): string {
  return setCookie(name, '', 0);
}

function readCookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim() || undefined;
  }
  return undefined;
}

async function readForm(request: IncomingMessage, limit = 2048): Promise<URLSearchParams | null> {
  if (!isForm(request)) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  // Decoded once, so a character split across chunks stays intact.
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function isForm(request: IncomingMessage): boolean {
  return /^application\/x-www-form-urlencoded\b/i.test(request.headers['content-type'] ?? '');
}

/** Rejects requests started by another site: browsers mark them in Sec-Fetch-Site and Origin. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  const origin = request.headers.origin;
  if (origin === undefined || origin === 'null') return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

type IdentityProvider = () => Identity | null;
type SessionsProvider = () => Sessions | null;

/** Session forms carry a task of up to 16,384 characters, percent-encoded. Larger tasks would be withheld anyway. */
const sessionFormLimit = 160_000;
const sessionPath = /^\/sessions\/([^/]+)$/;
const taskPath = /^\/sessions\/([^/]+)\/tasks$/;

const errorStatus: Record<SessionsErrorCode, number> = { invalid: 400, 'not-found': 404, 'not-turn-holder': 403, conflict: 409, withheld: 422 };
const errorHeading: Record<SessionsErrorCode, string> = {
  invalid: 'Check the form', 'not-found': 'Session not found', 'not-turn-holder': 'Not your turn', conflict: 'Already submitted', withheld: 'Not saved'
};

/** A per-session value another site cannot read, required on every Sessions form. */
function formToken(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('archon-lite sessions form').digest('base64url');
}

function sameToken(expected: string, proof: string | null): boolean {
  const actual = Buffer.from(proof ?? '');
  return actual.length === Buffer.byteLength(expected) && timingSafeEqual(actual, Buffer.from(expected));
}

/** The signed-in member behind this request, or null. Admission is checked on every request. */
async function signedIn(request: IncomingMessage, identity: IdentityProvider): Promise<Viewer | null> {
  const token = readCookie(request, sessionCookie);
  const service = token ? identity() : null;
  const member = token && service ? await service.authenticate(token) : null;
  return member && token && service ? { member, account: accountMenu(member, service.signOutToken(token)), formToken: formToken(token) } : null;
}

function unavailable(response: ServerResponse, viewer: Viewer) {
  html(response, 503, noticePage(viewer, 'Sessions unavailable', 'Sessions are unavailable right now. Try again shortly.'));
}

/** Runs one Sessions request, turning its refusals into pages and anything else into a generic 503. */
async function withSessions(response: ServerResponse, viewer: Viewer, sessions: SessionsProvider, back: string, work: (service: Sessions) => Promise<void>) {
  const service = sessions();
  if (!service) {
    unavailable(response, viewer);
    return;
  }
  try {
    await work(service);
  } catch (error) {
    if (error instanceof SessionsError) {
      html(response, errorStatus[error.code], noticePage(viewer, errorHeading[error.code], error.message, back));
    } else {
      console.error('Sessions request failed');
      unavailable(response, viewer);
    }
  }
}

/** A same-site form from a signed-in member carrying their form token; otherwise answers and returns null. */
async function postedForm(request: IncomingMessage, response: ServerResponse, viewer: Viewer | null): Promise<URLSearchParams | null> {
  if (!viewer || !sameOrigin(request)) {
    send(response, 403, 'Forbidden');
    return null;
  }
  const form = await readForm(request, sessionFormLimit);
  if (!form && isForm(request)) {
    html(response, 413, noticePage(viewer, 'Not saved', 'This task is too long to save. Shorten it and try again.'));
    return null;
  }
  if (!form || !sameToken(viewer.formToken, form.get('csrf'))) {
    send(response, 403, 'Forbidden');
    return null;
  }
  return form;
}

const isSort = (value: string): value is ListQuery['sort'] => Object.hasOwn(sortLabels, value);
const isOrder = (value: string): value is ListQuery['order'] => Object.hasOwn(orderLabels, value);

/** Reads sort, order and filters from the URL; null when any is repeated or not one the page offers. */
function homeView(search: URLSearchParams, member: Member): { view: HomeView; query: ListQuery } | null {
  const fields = ['sort', 'order', 'creator', 'participant'] as const;
  if (fields.some(key => search.getAll(key).length > 1)) return null;
  const [sortValue, orderValue, creatorValue, participantValue] = fields.map(key => search.get(key) ?? '');
  const sort = sortValue || 'activity';
  if (!isSort(sort)) return null;
  const order = orderValue || (sort === 'title' ? 'asc' : 'desc');
  if (!isOrder(order)) return null;
  const memberFilter = (value: string): number | undefined | null => {
    if (value === '') return undefined;
    if (value === 'me') return member.githubId;
    const id = /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : NaN;
    return Number.isSafeInteger(id) ? id : null;
  };
  const creator = memberFilter(creatorValue ?? '');
  const participant = memberFilter(participantValue ?? '');
  if (creator === null || participant === null) return null;
  return {
    view: { sort, order, creator: creatorValue ?? '', participant: participantValue ?? '' },
    query: { sort, order, creator, participant }
  };
}

/** The list view a session page came from, so its links lead back to it; an unusable view falls back to `/`. */
function carriedView(search: URLSearchParams, member: Member): string {
  const parsed = homeView(search, member);
  return parsed ? viewQuery(parsed.view) : '';
}

async function route(request: IncomingMessage, response: ServerResponse, identity: IdentityProvider, sessions: SessionsProvider, path: string, search: URLSearchParams): Promise<void> {
  if (path === '/auth/sign-out') {
    const service = identity();
    const token = readCookie(request, sessionCookie);
    const form = await readForm(request);
    // A sign-in this browser started earlier must not sign it back in; Identity cancels it.
    const pending = readCookie(request, signInCookie);
    if (!service || !token || !sameOrigin(request) || !form || !(await service.signOut(token, form.get('csrf') ?? '', pending))) {
      send(response, 403, 'Forbidden');
      return;
    }
    redirect(response, '/', [clearCookie(sessionCookie), clearCookie(signInCookie)]);
  } else if (path === '/') {
    const viewer = await signedIn(request, identity);
    if (!viewer) {
      html(response, 200, signedOutPage, readCookie(request, sessionCookie) ? [clearCookie(sessionCookie)] : []);
      return;
    }
    const parsed = homeView(search, viewer.member);
    if (!parsed) {
      html(response, 400, noticePage(viewer, 'Check the filters', 'Choose a sort, order and members from the lists.'));
      return;
    }
    await withSessions(response, viewer, sessions, '/', async service => {
      const [list, people] = await Promise.all([service.list(parsed.query), service.people()]);
      html(response, 200, homePage(viewer, parsed.view, list, people));
    });
  } else if (path === '/sessions' || taskPath.test(path)) {
    const id = taskPath.exec(path)?.[1];
    const form = await postedForm(request, response, await signedIn(request, identity));
    if (!form) return;
    // Checked again once the body has arrived, so a slow request cannot outlast sign-out or removal.
    const viewer = await signedIn(request, identity);
    if (!viewer) {
      send(response, 403, 'Forbidden');
      return;
    }
    const view = carriedView(search, viewer.member);
    await withSessions(response, viewer, sessions, id === undefined ? `/${view}` : `/sessions/${encodeURIComponent(id)}${view}`, async service => {
      const requestId = form.get('request');
      const task = form.get('task');
      const { sessionId } = id === undefined
        ? await service.createSession(viewer.member, { requestId, title: form.get('title'), repository: form.get('repository'), task })
        : await service.submitTask(viewer.member, id, { requestId, task });
      redirect(response, `/sessions/${sessionId}${view}`);
    });
  } else if (sessionPath.test(path)) {
    const viewer = await signedIn(request, identity);
    if (!viewer) {
      redirect(response, '/', readCookie(request, sessionCookie) ? [clearCookie(sessionCookie)] : []);
      return;
    }
    const view = carriedView(search, viewer.member);
    await withSessions(response, viewer, sessions, `/${view}`, async service => {
      const session = await service.session(sessionPath.exec(path)?.[1] ?? '');
      if (session) html(response, 200, sessionPage(viewer, session, view));
      else html(response, 404, noticePage(viewer, errorHeading['not-found'], 'This session does not exist.', `/${view}`));
    });
  } else if (path === '/auth/github') {
    const service = identity();
    if (!service) {
      html(response, 503, signInFailedPage);
      return;
    }
    let started: { browserToken: string; maxAge: number } | null;
    try {
      // A signed-in browser has nothing to start, so no sign-in can outlast its sign-out.
      const current = readCookie(request, sessionCookie);
      started = current && (await service.authenticate(current)) ? null : await service.beginSignIn(readCookie(request, signInCookie));
    } catch {
      html(response, 503, signInFailedPage);
      return;
    }
    if (!started) {
      redirect(response, '/');
      return;
    }
    redirect(response, '/auth/github/device', [setCookie(signInCookie, started.browserToken, started.maxAge)]);
  } else if (path === '/auth/github/device') {
    const token = readCookie(request, signInCookie);
    const service = identity();
    const progress = token && service ? await service.continueSignIn(token) : { status: 'failed' as const };
    switch (progress.status) {
      case 'pending':
        html(response, 200, devicePage(progress.userCode, progress.verificationUri, progress.refreshSeconds,
          createHash('sha256').update(token ?? '').update(':').update(progress.userCode).digest('hex')));
        break;
      case 'signed-in':
        redirect(response, '/', [clearCookie(signInCookie), setCookie(sessionCookie, progress.sessionToken, progress.maxAge)]);
        break;
      case 'not-admitted':
        redirect(response, '/not-admitted', [clearCookie(signInCookie)]);
        break;
      case 'failed':
        html(response, 200, signInFailedPage, token ? [clearCookie(signInCookie)] : []);
    }
  } else if (path === '/not-admitted') {
    html(response, 200, notAdmittedPage);
  } else if (path === '/assets/site.css') {
    send(response, 200, css, 'text/css; charset=utf-8');
  } else if (path === '/assets/site.js') {
    send(response, 200, siteScript, 'text/javascript; charset=utf-8');
  } else if (path === '/health') {
    send(response, 200, '{"status":"ok"}', 'application/json');
  } else {
    send(response, 404, 'Not found');
  }
}

/** Web's request handler. Identity and Sessions are resolved only when a request needs them. */
export function createWebHandler(identity: IdentityProvider, sessions: SessionsProvider = () => null) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    const url = request.url ?? '';
    const query = url.indexOf('?');
    const path = query < 0 ? url : url.slice(0, query);
    const search = new URLSearchParams(query < 0 ? '' : url.slice(query + 1));
    const allowed = path === '/auth/sign-out' || path === '/sessions' || taskPath.test(path) ? ['POST'] : ['GET', 'HEAD'];
    if (!allowed.includes(request.method ?? '')) {
      response.setHeader('Allow', allowed.join(', '));
      send(response, 405, 'Method not allowed');
      return;
    }
    route(request, response, identity, sessions, path, search).catch(() => {
      console.error('Archon-Lite request failed');
      if (!response.headersSent) send(response, 503, 'Service unavailable');
      else response.destroy();
    });
  };
}

let configured: Identity | null | undefined;

function environmentIdentity(): Identity | null {
  if (configured === undefined) {
    try {
      configured = identityFromEnvironment(process.env);
    } catch (error) {
      console.error(`Identity is not configured: ${error instanceof Error ? error.message : 'unknown error'}`);
      configured = null;
    }
  }
  return configured;
}

let configuredSessions: Sessions | null | undefined;

function environmentSessions(): Sessions | null {
  if (configuredSessions === undefined) {
    try {
      configuredSessions = sessionsFromEnvironment(process.env);
    } catch (error) {
      console.error(`Sessions is not configured: ${error instanceof Error ? error.message : 'unknown error'}`);
      configuredSessions = null;
    }
  }
  return configuredSessions;
}

export const handleWebRequest = createWebHandler(environmentIdentity, environmentSessions);
