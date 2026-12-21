// C-02 Web: HTTP routes, request checks (A-01), the sign-in gate, cookies and pages (A-19),
// security headers, forms and server-sent event streams. Knows HTTP and HTML only; session
// state comes from C-03 Sessions and sign-in decisions from C-10 Identity.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SESSION_LIFETIME_MS } from "../identity/identity.ts";
import type { Identity, User } from "../identity/identity.ts";
import type { AnswerResult, Capacity, ControlResult, SessionEvent, Sessions } from "../sessions/sessions.ts";
import { ANSWER_LIMIT, eventIdOf } from "../sessions/sessions.ts";
import {
  AVATAR_ORIGIN,
  INVALID_REPOSITORY,
  LOST_SESSION,
  PROMPT_LIMIT,
  SIGNIN_BUSY,
  SIGNIN_DENIED,
  SIGNIN_EXPIRED,
  SIGNIN_FAILED,
  devicePage,
  errorPage,
  homePage,
  notAdmittedPage,
  notFoundPage,
  sessionPage,
  signinPage,
} from "./html.ts";
import type { Account, Draft } from "./html.ts";

export const CONTENT_SECURITY_POLICY = `default-src 'self'; img-src 'self' ${AVATAR_ORIGIN}`;
/** A send without a request ID the page rendered (C-02). */
export const RELOAD_AND_SEND = "Reload the page and send again.";
/** A request ID that already made a run with other content (A-30). */
export const REQUEST_REUSED = "This request was already used for a different message.";
/** Nothing could be saved, so nothing was accepted (A-18, Flow 5). */
export const STORE_UNAVAILABLE = "The database is unavailable. Try again shortly.";
/** A Stop or Resume by anyone but the run's author (C-02). */
export const NOT_RUN_AUTHOR = "Only the run's author can do that.";
/** A Resume while another run holds the session or is queued, or of a run that is not stopped or blocked (C-02). */
export const RESUME_WHEN_FREE = "Resume when the session is free.";
/** A Stop or Resume of a run that already finished. */
export const RUN_ENDED = "This run has already ended.";
/** An answer to a run its author stopped: a late answer cannot restart it (C-02). */
export const RUN_STOPPED = "This run was stopped.";
/** An answer to a run with no open question: already answered, or not waiting (C-02). */
export const ALREADY_ANSWERED = "This question was already answered.";
export const TYPE_AN_ANSWER = "Type an answer first.";
export const ANSWER_TOO_LONG = `Answers can be at most ${ANSWER_LIMIT.toLocaleString("en-US")} characters.`;
/** A control post without this browser session's form token. */
export const FORGED_CONTROL = "Forbidden: use this site's own page.";
export const SIGN_IN_FIRST = "Sign in first.";
export const SESSION_COOKIE = "__Host-archon_session";
export const SIGNIN_COOKIE = "__Host-archon_signin";
/** How often an open stream rechecks its browser session (C-02). */
export const STREAM_RECHECK_MS = 60_000;
/** The loopback address, where localhost also names this server (A-01). */
export const LOOPBACK_HOST = "127.0.0.1";

const MAX_BODY_BYTES = 1024 * 1024;
/** A stream cursor: a committed sequence, digits only. */
const CURSOR = /^\d{1,15}$/;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SESSION_PATH = new RegExp(`^/sessions/(${UUID})$`);
const SESSION_EVENTS_PATH = new RegExp(`^/sessions/(${UUID})/events$`);
const MESSAGES_PATH = /^\/sessions\/([^/]+)\/messages$/;
const CONTROL_PATH = new RegExp(`^/sessions/(${UUID})/runs/(${UUID})/(stop|resume|answer)$`);
const REQUEST_ID = new RegExp(`^${UUID}$`);
const STATIC_FILES: Record<string, string> = {
  "/static/style.css": "text/css; charset=utf-8",
  "/static/app.js": "text/javascript; charset=utf-8",
};
const SAFE_TYPE_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
/** How long a browser waits before reconnecting a dropped stream. */
const RECONNECT_MS = 1000;
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  // no-referrer would make browsers send "Origin: null" on this site's own form posts.
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};

export interface WebOptions {
  /** Every request but the open routes needs a browser session it admits (A-19). */
  identity: Identity;
  /** Receives one line per unexpected request failure (error type name only). */
  log?: (line: string) => void;
  /** The configured listening address; Host and Origin must name it. Default 127.0.0.1. */
  host?: string;
  /** How often open streams recheck their browser session (tests shorten it). Default STREAM_RECHECK_MS. */
  streamRecheckMs?: number;
  /** What Main measured at start (C-01), shown at the foot of the home page. */
  capacity?: Capacity;
}

class BodyTooLarge extends Error {}

function send(res: ServerResponse, status: number, contentType: string, body: string, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": String(Buffer.byteLength(body)),
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(body);
}

const html = (res: ServerResponse, status: number, body: string) => send(res, status, "text/html; charset=utf-8", body);
const text = (res: ServerResponse, status: number, body: string) => send(res, status, "text/plain; charset=utf-8", body);
const redirect = (res: ServerResponse, location: string) => send(res, 303, "text/plain; charset=utf-8", "", { Location: location });

function typeName(error: unknown): string {
  const name: unknown = typeof error === "object" && error !== null ? error.constructor?.name : typeof error;
  return typeof name === "string" && SAFE_TYPE_NAME.test(name) ? name : "Object";
}

/** The names this server answers to: <host>:<port>, plus localhost:<port> on loopback only (A-01). */
function authorities(host: string, req: IncomingMessage): string[] {
  const port = req.socket.localPort;
  return host === LOOPBACK_HOST ? [`${host}:${port}`, `localhost:${port}`] : [`${host}:${port}`];
}

function allowedHost(host: string, req: IncomingMessage): boolean {
  const name = req.headers.host?.toLowerCase();
  return name !== undefined && authorities(host, req).includes(name);
}

/** A post or stream must not come from another site: its Origin, or failing that Sec-Fetch-Site, must be this server. */
function sameOrigin(host: string, req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  // The scheme is the connection's own: https over TLS, http on plain loopback (C-01).
  const scheme = "encrypted" in req.socket && req.socket.encrypted === true ? "https" : "http";
  if (origin !== undefined) return authorities(host, req).some((name) => origin === `${scheme}://${name}`);
  const site = req.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin" || site === "none";
}

/** The named cookie's value, if the request has one. */
function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** `__Host-` cookies: Secure, Path=/ and no Domain; Lax so following a link here from another site still carries them. */
const setCookie = (name: string, value: string, maxAgeMs: number) =>
  `${name}=${value}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Lax`;
const clearCookie = (name: string) => setCookie(name, "", 0);

/** A server-sent event: committed updates carry their sequence as `id` (C-02). */
interface Outgoing {
  event: string;
  data: unknown;
  id?: number | undefined;
}

const outgoing = (event: SessionEvent): Outgoing => ({ event: event.type, data: event, id: eventIdOf(event) });

/**
 * Starts a server-sent event stream: `first` (a snapshot, or a replay), then each change the
 * subscriptions deliver. The caller computes `first` in the tick it subscribes, so no change
 * is lost or repeated. Closing the connection releases the listeners only.
 */
function eventStream(
  res: ServerResponse,
  first: Outgoing[],
  subscribe: (forward: (event: SessionEvent) => void) => Array<() => void>,
  signedIn: () => boolean,
  recheckMs: number,
): void {
  res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8" });
  /** Ends the stream once its browser session has ended (A-19); true while it may go on. */
  const stillSignedIn = () => {
    if (res.destroyed || res.writableEnded) return false;
    if (signedIn()) return true;
    res.end();
    return false;
  };
  const write = ({ event, data, id }: Outgoing) => {
    if (stillSignedIn()) res.write(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  res.write(`retry: ${RECONNECT_MS}\n\n`);
  first.forEach(write);
  const unsubscribes = subscribe((event) => write(outgoing(event)));
  const recheck = setInterval(stillSignedIn, recheckMs);
  const release = () => {
    clearInterval(recheck);
    unsubscribes.forEach((unsubscribe) => unsubscribe());
  };
  res.once("close", release);
  if (res.destroyed) release();
}

/** A cursor this process cannot continue: the page reloads its history; the stream ends (C-02, Flow 10). */
function reloadStream(res: ServerResponse): void {
  res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8" });
  res.end(`retry: ${RECONNECT_MS}\n\nevent: reload\ndata: {}\n\n`);
}

/**
 * Keeps at most MAX_BODY_BYTES, but reads an oversized body to its end before refusing it:
 * closing on unread data resets the connection and the client could lose the 413 answer.
 */
async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size <= MAX_BODY_BYTES) chunks.push(buffer);
  }
  if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** A form's text equals the expected one, compared in constant time. */
function sameText(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** Each refused control's status and fixed text (C-02); `not-found` shows the lost page. */
const CONTROL_REFUSALS: Record<Exclude<ControlResult | AnswerResult, "ok" | "not-found">, [number, string]> = {
  "not-author": [403, NOT_RUN_AUTHOR],
  busy: [409, RESUME_WHEN_FREE],
  ended: [409, RUN_ENDED],
  unavailable: [503, STORE_UNAVAILABLE],
  stopped: [409, RUN_STOPPED],
  answered: [409, ALREADY_ANSWERED],
};

/** The form's request ID if it is one the page could have rendered (a random UUID, C-02). */
function requestIdFrom(form: URLSearchParams): string | undefined {
  const value = form.get("requestId") ?? "";
  return REQUEST_ID.test(value) ? value : undefined;
}

/** Line breaks are normalized so a browser's CRLF counts as one character. */
function promptFrom(form: URLSearchParams): string {
  return (form.get("prompt") ?? "").replace(/\r\n?/g, "\n");
}

function promptProblem(prompt: string): { status: number; message: string } | undefined {
  if (prompt.trim() === "") return { status: 400, message: "Type a message first." };
  if ([...prompt].length > PROMPT_LIMIT) {
    return { status: 413, message: `Messages can be at most ${PROMPT_LIMIT.toLocaleString("en-US")} characters.` };
  }
  return undefined;
}

export function createWebHandler(sessions: Sessions, options: WebOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const { identity, capacity } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  const host = options.host ?? LOOPBACK_HOST;
  const recheckMs = options.streamRecheckMs ?? STREAM_RECHECK_MS;
  const staticCache = new Map<string, string>();
  /** Names this server process in its pages: a cursor from another process cannot be continued (C-02, Flow 10). */
  const boot = randomUUID();

  /**
   * A stream's cursor: the Last-Event-ID its browser resends, else the `after` its page named;
   * `reload` if malformed or not from this process; undefined if none (A-01).
   */
  function cursorOf(req: IncomingMessage, url: URL): number | "reload" | undefined {
    const header = req.headers["last-event-id"];
    const raw = typeof header === "string" ? header : (url.searchParams.get("after") ?? undefined);
    if (raw === undefined) return undefined;
    return CURSOR.test(raw) && url.searchParams.get("boot") === boot ? Number(raw) : "reload";
  }

  async function staticFile(path: string): Promise<string> {
    let body = staticCache.get(path);
    if (body === undefined) {
      body = await readFile(new URL(`.${path}`, import.meta.url), "utf8");
      staticCache.set(path, body);
    }
    return body;
  }

  function lost(res: ServerResponse, account: Account): void {
    html(res, 404, notFoundPage(account, sessions.list(), LOST_SESSION));
  }

  /**
   * A send's refusal and what its form shows again: a reused or malformed request ID gets a new
   * one; during an outage the draft and its request ID stay, so sending again is the same request.
   */
  function refusal(result: "request-reused" | "unavailable" | "invalid-request", requestId: string, prompt: string): { status: number; message: string; form: Draft } {
    if (result === "unavailable") return { status: 503, message: STORE_UNAVAILABLE, form: { requestId, prompt } };
    return result === "request-reused" ? { status: 409, message: REQUEST_REUSED, form: {} } : { status: 400, message: RELOAD_AND_SEND, form: {} };
  }

  async function postMessage(req: IncomingMessage, res: ServerResponse, account: Account, user: User, id: string): Promise<void> {
    if (!sessions.get(id)) return lost(res, account);
    const form = await readForm(req);
    const prompt = promptFrom(form);
    const requestId = requestIdFrom(form);
    const problem = promptProblem(prompt);
    const page = (status: number, message: string, draft?: Draft) => {
      const view = sessions.get(id);
      return view ? html(res, status, sessionPage(account, sessions.list(), view, boot, message, draft)) : lost(res, account);
    };
    if (problem) return page(problem.status, problem.message);
    const result = requestId === undefined ? "invalid-request" : await sessions.send(id, prompt, user.githubId, requestId);
    if (typeof result === "object") return redirect(res, `/sessions/${result.sessionId}`);
    if (result === "not-found") return lost(res, account);
    const refused = refusal(result, requestId ?? "", prompt);
    page(refused.status, refused.message, refused.form);
  }

  async function postSession(req: IncomingMessage, res: ServerResponse, account: Account, user: User): Promise<void> {
    const form = await readForm(req);
    const prompt = promptFrom(form);
    const problem = promptProblem(prompt);
    if (problem) return html(res, problem.status, homePage(account, sessions.list(), problem.message, capacity));
    const requestId = requestIdFrom(form);
    // An empty Repository field starts a chat-only session; Sessions checks any other value (C-03).
    const repository = (form.get("repository") ?? "").trim() || undefined;
    const created = requestId === undefined ? "invalid-request" : await sessions.create(prompt, user.githubId, repository, requestId);
    if (typeof created === "object") return redirect(res, `/sessions/${created.sessionId}`);
    if (created === "invalid-repository") return html(res, 400, homePage(account, sessions.list(), INVALID_REPOSITORY, capacity));
    const refused = refusal(created, requestId ?? "", prompt);
    const draft = refused.status === 503 ? { ...refused.form, repository: repository ?? "" } : refused.form;
    html(res, refused.status, homePage(account, sessions.list(), refused.message, capacity, draft));
  }

  /**
   * Stop or Resume (C-02): needs the form token of this browser session (the Origin was checked
   * already), then 303 back to the session, or its page with Sessions' fixed refusal.
   */
  async function postControl(req: IncomingMessage, res: ServerResponse, account: Account, user: User, id: string, runId: string, action: "stop" | "resume" | "answer"): Promise<void> {
    const form = await readForm(req);
    if (!sameText(form.get("form_token") ?? "", account.formToken)) return text(res, 403, FORGED_CONTROL);
    const page = (status: number, message: string, draft: Draft = {}) => {
      const view = sessions.get(id);
      return view ? html(res, status, sessionPage(account, sessions.list(), view, boot, undefined, draft, message)) : lost(res, account);
    };
    let result: AnswerResult | ControlResult;
    let draft: Draft = {};
    if (action === "answer") {
      const answer = (form.get("answer") ?? "").replace(/\r\n?/g, "\n");
      if (!sessions.get(id)) return lost(res, account);
      if (answer.trim() === "") return page(400, TYPE_AN_ANSWER);
      if ([...answer].length > ANSWER_LIMIT) return page(413, ANSWER_TOO_LONG, { answer });
      result = await sessions.answer(id, runId, user.githubId, answer);
      // After an outage the answer typed stays in its box, so answering again is one click.
      if (result === "unavailable") draft = { answer };
    } else {
      result = action === "stop" ? await sessions.stop(id, runId, user.githubId) : await sessions.resume(id, runId, user.githubId);
    }
    if (result === "ok") return redirect(res, `/sessions/${id}`);
    if (result === "not-found") return lost(res, account);
    const [status, message] = CONTROL_REFUSALS[result];
    page(status, message, draft);
  }

  /**
   * The device sign-in page (C-02): the code while GitHub waits; once ready, the session cookie
   * and home; else the "not admitted" page or the sign-in page with one fixed reason and Try again.
   */
  async function device(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const result = await identity.poll(cookieOf(req, SIGNIN_COOKIE));
    if (result.status === "pending") return html(res, 200, devicePage(result.userCode, result.verificationUri));
    const cleared = clearCookie(SIGNIN_COOKIE);
    if (result.status === "signed-in") {
      return send(res, 303, "text/plain; charset=utf-8", "", {
        Location: "/",
        "Set-Cookie": [cleared, setCookie(SESSION_COOKIE, result.sessionCookie, SESSION_LIFETIME_MS)],
      });
    }
    if (result.status === "not-admitted") return send(res, 403, "text/html; charset=utf-8", notAdmittedPage(), { "Set-Cookie": cleared });
    const reason = result.status === "expired" ? SIGNIN_EXPIRED : result.status === "denied" ? SIGNIN_DENIED : SIGNIN_FAILED;
    send(res, 400, "text/html; charset=utf-8", signinPage(reason, "Try again"), { "Set-Cookie": cleared });
  }

  /** Starts a device sign-in: its cookie for as long as the code lasts, then the device page. */
  async function begin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.resume();
    const begun = await identity.begin();
    if (begun === "busy") return html(res, 429, signinPage(SIGNIN_BUSY));
    if (begun === "failed") return html(res, 502, signinPage(SIGNIN_FAILED, "Try again"));
    send(res, 303, "text/plain; charset=utf-8", "", { Location: "/signin/device", "Set-Cookie": setCookie(SIGNIN_COOKIE, begun.signinCookie, begun.expiresInMs) });
  }

  /** Needs the form's anti-forgery token (the Origin was checked already); ends this browser's session only. */
  async function signOut(req: IncomingMessage, res: ServerResponse, cookie: string | undefined): Promise<void> {
    const formToken = (await readForm(req)).get("form_token") ?? undefined;
    if (!(await identity.signOut(cookie, formToken))) return text(res, 403, "Forbidden: sign out from this site's own page.");
    send(res, 303, "text/plain; charset=utf-8", "", { Location: "/signin", "Set-Cookie": clearCookie(SESSION_COOKIE) });
  }

  // Order: Host, then Origin, then the open routes, then the sign-in gate (A-01, A-19), then routing.
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!allowedHost(host, req)) return text(res, 400, "Bad request: unexpected Host.");
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const read = method === "GET" || method === "HEAD";
    const stream = method === "GET" && (path === "/events" || path.endsWith("/events"));
    // Posts and event streams must come from this server's own pages.
    if ((!read || stream) && !sameOrigin(host, req)) return text(res, 403, "Forbidden: cross-site request.");
    if (read && path === "/healthz") return text(res, 200, "ok");
    if (read && STATIC_FILES[path]) return send(res, 200, STATIC_FILES[path], await staticFile(path));
    const cookie = cookieOf(req, SESSION_COOKIE);
    if (read && path === "/signin") return identity.check(cookie) ? redirect(res, "/") : html(res, 200, signinPage());
    if (method === "POST" && path === "/auth/github") return begin(req, res);
    if (read && path === "/signin/device") return device(req, res);
    if (read && path === "/signin/device/status") {
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ status: identity.peek(cookieOf(req, SIGNIN_COOKIE)) }));
    }
    const user = identity.check(cookie);
    if (!user || cookie === undefined) {
      req.resume();
      return read && !stream ? redirect(res, "/signin") : text(res, 401, SIGN_IN_FIRST);
    }
    if (method === "POST" && path === "/signout") return signOut(req, res, cookie);
    const account: Account = { login: user.login, avatarUrl: user.avatarUrl, formToken: identity.formToken(cookie) };
    const signedIn = () => identity.check(cookie) !== undefined;

    if (read && path === "/") return html(res, 200, homePage(account, sessions.list(), undefined, capacity));
    if (stream && path === "/events") {
      return eventStream(res, [{ event: "snapshot", data: { sessions: sessions.list() } }], (forward) => [sessions.subscribe("list", forward)], signedIn, recheckMs);
    }
    const eventsMatch = SESSION_EVENTS_PATH.exec(path);
    if (stream && eventsMatch?.[1]) {
      const id = eventsMatch[1];
      const view = sessions.get(id);
      if (!view) return lost(res, account);
      // A page names the sequence it shows (or its stream the last ID it got): only the updates since are sent.
      const cursor = cursorOf(req, url);
      const replayed = cursor === undefined ? undefined : cursor === "reload" ? cursor : sessions.replay(id, cursor);
      if (replayed === "reload") return reloadStream(res);
      // One stream per tab: every summary for the sidebar, plus this session's turns.
      const first: Outgoing[] = replayed
        ? [{ event: "snapshot", data: { sessions: sessions.list() } }, ...replayed.map(outgoing)]
        : [{ event: "snapshot", data: { sessions: sessions.list(), session: view } }];
      return eventStream(
        res,
        first,
        (forward) => [
          sessions.subscribe("list", forward),
          sessions.subscribe({ id }, (event) => {
            if (event.type !== "session-changed") forward(event);
          }),
        ],
        signedIn,
        recheckMs,
      );
    }
    const sessionMatch = SESSION_PATH.exec(path);
    if (read && sessionMatch?.[1]) {
      const view = sessions.get(sessionMatch[1]);
      return view ? html(res, 200, sessionPage(account, sessions.list(), view, boot)) : lost(res, account);
    }
    if (read && path.startsWith("/sessions/")) return lost(res, account);
    if (method === "POST" && path === "/sessions") return postSession(req, res, account, user);
    const messagesMatch = MESSAGES_PATH.exec(path);
    if (method === "POST" && messagesMatch?.[1]) return postMessage(req, res, account, user, messagesMatch[1]);
    const controlMatch = CONTROL_PATH.exec(path);
    if (method === "POST" && controlMatch?.[1] && controlMatch[2] && (controlMatch[3] === "stop" || controlMatch[3] === "resume" || controlMatch[3] === "answer")) {
      return postControl(req, res, account, user, controlMatch[1], controlMatch[2], controlMatch[3]);
    }
    html(res, 404, notFoundPage(account, sessions.list(), "There is no page at this address."));
  }

  return (req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof BodyTooLarge) {
        if (!res.headersSent) return send(res, 413, "text/plain; charset=utf-8", "The request is too large.", { Connection: "close" });
      } else {
        log(`request failed: ${typeName(error)}`);
        if (!res.headersSent) return html(res, 500, errorPage());
      }
      res.destroy();
    });
  };
}
