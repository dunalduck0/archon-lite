// C-02 Web: HTTP routes, request checks (A-01), security headers, forms and
// server-sent event streams. Knows HTTP and HTML only; all session state comes from C-03 Sessions.
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionEvent, Sessions } from "../sessions/sessions.ts";
import { LOST_SESSION, PROMPT_LIMIT, errorPage, homePage, notFoundPage, sessionPage } from "./html.ts";

export const CONTENT_SECURITY_POLICY = "default-src 'self'";
export const BUSY_MESSAGE = "This session is still replying";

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

/** Host must name this loopback server: 127.0.0.1:<port> or localhost:<port> (A-01). */
function allowedHost(req: IncomingMessage): boolean {
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/** A post must not come from another site: its Origin, or failing that Sec-Fetch-Site, must be this server. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const port = req.socket.localPort;
  if (origin !== undefined) return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
  const site = req.headers["sec-fetch-site"];
  return site === undefined || site === "same-origin" || site === "none";
}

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

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!allowedHost(req)) return text(res, 400, "Bad request: unexpected Host.");
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const read = method === "GET" || method === "HEAD";
    const stream = method === "GET" && (path === "/events" || path.endsWith("/events"));
    // Posts and event streams must come from this server's own pages.
    if ((!read || stream) && !sameOrigin(req)) return text(res, 403, "Forbidden: cross-site request.");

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
