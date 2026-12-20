// C-02 Web: HTTP routes, request checks (A-01), the access-key cookie and form (A-12),
// security headers, forms and server-sent event streams. Knows HTTP and HTML only; session
// state comes from C-03 Sessions and key and token decisions from C-06 Access.
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { LOOPBACK_HOST, TOKEN_LIFETIME_MS, needsAccess } from "../access/access.ts";
import type { Access } from "../access/access.ts";
import type { SessionEvent, Sessions } from "../sessions/sessions.ts";
import { LOST_SESSION, PROMPT_LIMIT, accessPage, errorPage, homePage, notFoundPage, sessionPage } from "./html.ts";

export const CONTENT_SECURITY_POLICY = "default-src 'self'";
export const BUSY_MESSAGE = "This session is still replying";
export const WRONG_KEY = "That key is not right.";
export const TOO_MANY_ATTEMPTS = "Too many attempts. Wait a minute.";
export const KEY_REQUIRED = "Enter the access key first: open /access.";
export const ACCESS_COOKIE = "archon_access";

const MAX_BODY_BYTES = 1024 * 1024;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SESSION_PATH = new RegExp(`^/sessions/(${UUID})$`);
const SESSION_EVENTS_PATH = new RegExp(`^/sessions/(${UUID})/events$`);
const MESSAGES_PATH = /^\/sessions\/([^/]+)\/messages$/;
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
  /** Receives one line per unexpected request failure (error type name only). */
  log?: (line: string) => void;
  /** The configured listening address; Host and Origin must name it. Default 127.0.0.1. */
  host?: string;
  /** Required for any address but 127.0.0.1: every request except health and the key form needs its cookie. */
  access?: Access;
}

class BodyTooLarge extends Error {}

function send(res: ServerResponse, status: number, contentType: string, body: string, headers: Record<string, string> = {}): void {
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
  if (origin !== undefined) return authorities(host, req).some((name) => origin === `http://${name}`);
  const site = req.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin" || site === "none";
}

/** The archon_access cookie's value, if the request has one. */
function accessToken(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === ACCESS_COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

const ACCESS_COOKIE_ATTRIBUTES = `Path=/; Max-Age=${TOKEN_LIFETIME_MS / 1000}; HttpOnly; SameSite=Strict`;

/**
 * Starts a server-sent event stream: a full snapshot first, then each change the
 * subscriptions deliver. Snapshot and subscription happen in the same tick, so no
 * change is lost or repeated. Closing the connection releases the listeners only.
 */
function eventStream(
  res: ServerResponse,
  snapshot: unknown,
  subscribe: (forward: (event: SessionEvent) => void) => Array<() => void>,
): void {
  res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8" });
  const write = (event: string, data: unknown) => {
    if (!res.destroyed && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  res.write(`retry: ${RECONNECT_MS}\n\n`);
  write("snapshot", snapshot);
  const unsubscribes = subscribe((event) => write(event.type, event));
  const release = () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  res.once("close", release);
  if (res.destroyed) release();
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

export function createWebHandler(sessions: Sessions, options: WebOptions = {}): (req: IncomingMessage, res: ServerResponse) => void {
  const log = options.log ?? ((line: string) => console.error(line));
  const host = options.host ?? LOOPBACK_HOST;
  const access = options.access;
  if (needsAccess(host) && !access) throw new Error("a server off loopback needs Access (C-06)");
  const staticCache = new Map<string, string>();

  async function staticFile(path: string): Promise<string> {
    let body = staticCache.get(path);
    if (body === undefined) {
      body = await readFile(new URL(`.${path}`, import.meta.url), "utf8");
      staticCache.set(path, body);
    }
    return body;
  }

  function lost(res: ServerResponse): void {
    html(res, 404, notFoundPage(sessions.list(), LOST_SESSION));
  }

  async function postMessage(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    if (!sessions.get(id)) return lost(res);
    const prompt = promptFrom(await readForm(req));
    const problem = promptProblem(prompt);
    const result = problem ? undefined : sessions.send(id, prompt);
    if (result === "started") return redirect(res, `/sessions/${id}`);
    const view = sessions.get(id);
    if (!view || result === "not-found") return lost(res);
    const status = problem ? problem.status : 409;
    html(res, status, sessionPage(sessions.list(), view, problem ? problem.message : BUSY_MESSAGE));
  }

  async function postSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const prompt = promptFrom(await readForm(req));
    const problem = promptProblem(prompt);
    if (problem) return html(res, problem.status, homePage(sessions.list(), problem.message));
    redirect(res, `/sessions/${sessions.create(prompt).id}`);
  }

  /** GET shows the key form; POST redeems the key. On loopback both go home. */
  async function keyRoute(req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
    if (!access) {
      req.resume();
      return redirect(res, "/");
    }
    if (method === "GET" || method === "HEAD") return html(res, 200, accessPage());
    if (method !== "POST") return text(res, 405, "Method not allowed.");
    const result = await access.redeem((await readForm(req)).get("key") ?? "");
    if (result === "wrong") return html(res, 401, accessPage(WRONG_KEY));
    if (result === "limited") return html(res, 429, accessPage(TOO_MANY_ATTEMPTS));
    send(res, 303, "text/plain; charset=utf-8", "", { Location: "/", "Set-Cookie": `${ACCESS_COOKIE}=${result.token}; ${ACCESS_COOKIE_ATTRIBUTES}` });
  }

  // Order: Host, then Origin, then the open routes, then the key (A-01, A-12), then routing.
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!allowedHost(host, req)) return text(res, 400, "Bad request: unexpected Host.");
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const read = method === "GET" || method === "HEAD";
    const stream = method === "GET" && (path === "/events" || path.endsWith("/events"));
    // Posts and event streams must come from this server's own pages.
    if ((!read || stream) && !sameOrigin(host, req)) return text(res, 403, "Forbidden: cross-site request.");
    if (read && path === "/healthz") return text(res, 200, "ok");
    if (path === "/access") return keyRoute(req, res, method);
    if (access && !(await access.check(accessToken(req)))) {
      req.resume();
      return read && !stream ? html(res, 401, accessPage()) : text(res, 401, KEY_REQUIRED);
    }

    if (read && path === "/") return html(res, 200, homePage(sessions.list()));
    if (read && STATIC_FILES[path]) return send(res, 200, STATIC_FILES[path], await staticFile(path));
    if (stream && path === "/events") {
      return eventStream(res, { sessions: sessions.list() }, (forward) => [sessions.subscribe("list", forward)]);
    }
    const eventsMatch = SESSION_EVENTS_PATH.exec(path);
    if (stream && eventsMatch?.[1]) {
      const id = eventsMatch[1];
      const view = sessions.get(id);
      if (!view) return lost(res);
      // One stream per tab: every summary for the sidebar, plus this session's turns.
      return eventStream(res, { sessions: sessions.list(), session: view }, (forward) => [
        sessions.subscribe("list", forward),
        sessions.subscribe({ id }, (event) => {
          if (event.type !== "session-changed") forward(event);
        }),
      ]);
    }
    const sessionMatch = SESSION_PATH.exec(path);
    if (read && sessionMatch?.[1]) {
      const view = sessions.get(sessionMatch[1]);
      return view ? html(res, 200, sessionPage(sessions.list(), view)) : lost(res);
    }
    if (read && path.startsWith("/sessions/")) return lost(res);
    if (method === "POST" && path === "/sessions") return postSession(req, res);
    const messagesMatch = MESSAGES_PATH.exec(path);
    if (method === "POST" && messagesMatch?.[1]) return postMessage(req, res, messagesMatch[1]);
    html(res, 404, notFoundPage(sessions.list(), "There is no page at this address."));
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
