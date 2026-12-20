import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidRunTransitionError,
  RunNotFoundError,
  SessionNotFoundError,
  type SessionEvent,
  type SessionStore,
} from "../sessions/index.ts";
import { renderErrorPage, renderHomePage, renderSessionPage } from "./templates.ts";

export { escapeHtml, renderSafeMarkdown, sanitizeLinkUrl } from "./markdown.ts";

const FORBIDDEN_BIND_HOSTS = new Set(["0.0.0.0", "::", "[::]", "::0", "0:0:0:0:0:0:0:0"]);

export class InvalidBindHostError extends Error {
  readonly host: string;

  constructor(host: string) {
    super(
      `Refusing to bind to wildcard or unsafe host "${host}". Bind to an explicit loopback (127.0.0.1) or private LAN IP address instead.`,
    );
    this.name = "InvalidBindHostError";
    this.host = host;
  }
}

export function assertSafeBindHost(host: string): string {
  const normalized = host.trim();
  if (normalized.length === 0 || FORBIDDEN_BIND_HOSTS.has(normalized.toLowerCase())) {
    throw new InvalidBindHostError(host);
  }
  return normalized;
}

export interface WebServerOptions {
  readonly sessions: SessionStore;
  readonly host?: string;
  readonly port?: number;
}

export interface WebServerAddress {
  readonly host: string;
  readonly port: number;
  readonly url: string;
}

export interface WebServer {
  start(): Promise<WebServerAddress>;
  stop(): Promise<void>;
  address(): WebServerAddress | undefined;
  activeSseCount(): number;
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4301;
const MAX_BODY_BYTES = 64 * 1024;
const SSE_HEARTBEAT_MS = 15_000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.join(__dirname, "assets");

const STATIC_ASSETS: ReadonlyMap<string, { fileName: string; contentType: string }> = new Map([
  ["/assets/styles.css", { fileName: "styles.css", contentType: "text/css; charset=utf-8" }],
  ["/assets/app.js", { fileName: "app.js", contentType: "text/javascript; charset=utf-8" }],
  ["/assets/markdown.js", { fileName: "markdown.js", contentType: "text/javascript; charset=utf-8" }],
]);

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body exceeds the maximum allowed size.");
    this.name = "PayloadTooLargeError";
  }
}

class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

function acceptsJson(req: IncomingMessage): boolean {
  const accept = req.headers.accept ?? "";
  return accept.includes("application/json");
}

function createNonce(): string {
  return randomBytes(16).toString("base64");
}

function applySecurityHeaders(res: ServerResponse, nonce?: string): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (nonce !== undefined) {
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`,
    );
  }
}

function sendHtml(res: ServerResponse, status: number, html: string, nonce: string): void {
  applySecurityHeaders(res, nonce);
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(html);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  applySecurityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", reject);
  });
}

async function parseFormOrJson(req: IncomingMessage): Promise<Record<string, string>> {
  const raw = await readBody(req);
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

  if (contentType === "application/json") {
    if (raw.trim().length === 0) {
      return {};
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new BadRequestError("Request body must be valid JSON.");
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new BadRequestError("Request body must be a JSON object.");
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") {
        result[key] = value;
      }
    }
    return result;
  }

  const params = new URLSearchParams(raw);
  const result: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    result[key] = value;
  }
  return result;
}

function writeSseEvent(
  res: ServerResponse,
  eventName: string,
  data: unknown,
  id?: number,
): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  const idPrefix = id !== undefined ? `id: ${id}\n` : "";
  res.write(`${idPrefix}event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getHeaderString(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value[0];
  }
  return undefined;
}

export function createWebServer(options: WebServerOptions): WebServer {
  const { sessions } = options;
  const host = assertSafeBindHost(options.host ?? DEFAULT_HOST);
  const port = options.port ?? DEFAULT_PORT;

  const activeSseCleanups = new Set<() => void>();
  let server: Server | undefined;
  let boundAddress: WebServerAddress | undefined;

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const requestUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const pathname = requestUrl.pathname;

    // Static assets (allowlisted only — no path traversal)
    if (method === "GET" && pathname.startsWith("/assets/")) {
      const asset = STATIC_ASSETS.get(pathname);
      if (asset === undefined) {
        const nonce = createNonce();
        sendHtml(
          res,
          404,
          renderErrorPage({
            status: 404,
            title: "Not Found",
            message: "The requested asset was not found.",
            nonce,
          }),
          nonce,
        );
        return;
      }
      const content = await fs.promises.readFile(path.join(ASSETS_DIR, asset.fileName), "utf8");
      applySecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", asset.contentType);
      res.setHeader("Cache-Control", "no-cache");
      res.end(content);
      return;
    }

    // GET / — Home page
    if (method === "GET" && pathname === "/") {
      const nonce = createNonce();
      const html = renderHomePage({
        sessions: sessions.listSessions(),
        nonce,
      });
      sendHtml(res, 200, html, nonce);
      return;
    }

    // POST /sessions — Create session and redirect (303)
    if (method === "POST" && pathname === "/sessions") {
      const body = await parseFormOrJson(req);
      const created = sessions.createSession(
        body.title !== undefined ? { title: body.title } : undefined,
      );
      applySecurityHeaders(res);
      res.statusCode = 303;
      res.setHeader("Location", `/sessions/${encodeURIComponent(created.id)}`);
      res.end();
      return;
    }

    // Match /sessions/:id/runs/:runId/(stop|resume|answer)
    const runActionMatch = /^\/sessions\/([^/]+)\/runs\/([^/]+)\/(stop|resume|answer)$/.exec(
      pathname,
    );
    if (runActionMatch !== null && method === "POST") {
      let sessionId: string;
      let runId: string;
      try {
        sessionId = decodeURIComponent(runActionMatch[1]!);
        runId = decodeURIComponent(runActionMatch[2]!);
      } catch {
        throw new BadRequestError("Malformed session or run identifier.");
      }
      const action = runActionMatch[3] as "stop" | "resume" | "answer";

      try {
        let updatedRun;
        if (action === "stop") {
          if (typeof sessions.stopRun !== "function") {
            throw new Error("Session store does not support stopRun.");
          }
          updatedRun = sessions.stopRun(sessionId, runId);
        } else if (action === "resume") {
          if (typeof sessions.resumeRun !== "function") {
            throw new Error("Session store does not support resumeRun.");
          }
          updatedRun = sessions.resumeRun(sessionId, runId);
        } else {
          if (typeof sessions.answerRun !== "function") {
            throw new Error("Session store does not support answerRun.");
          }
          const body = await parseFormOrJson(req);
          updatedRun = sessions.answerRun(sessionId, runId, body.answer ?? "");
        }

        if (acceptsJson(req)) {
          sendJson(res, 200, { run: updatedRun });
        } else {
          applySecurityHeaders(res);
          res.statusCode = 303;
          res.setHeader("Location", `/sessions/${encodeURIComponent(sessionId)}`);
          res.end();
        }
        return;
      } catch (error) {
        if (error instanceof InvalidPromptError) {
          if (acceptsJson(req)) {
            sendJson(res, 400, { error: error.message });
            return;
          }
          const snapshot = sessions.getSession(sessionId);
          const nonce = createNonce();
          sendHtml(
            res,
            400,
            renderSessionPage({
              session: snapshot,
              sessions: sessions.listSessions(),
              nonce,
              errorMessage: error.message,
            }),
            nonce,
          );
          return;
        }
        if (error instanceof InvalidRunTransitionError) {
          if (acceptsJson(req)) {
            sendJson(res, 409, {
              error: error.message,
              code: "INVALID_RUN_TRANSITION",
              currentStatus: error.currentStatus,
            });
            return;
          }
          const snapshot = sessions.getSession(sessionId);
          const nonce = createNonce();
          sendHtml(
            res,
            409,
            renderSessionPage({
              session: snapshot,
              sessions: sessions.listSessions(),
              nonce,
              errorMessage: error.message,
            }),
            nonce,
          );
          return;
        }
        throw error;
      }
    }

    // Match /sessions/:id, /sessions/:id/prompts, /sessions/:id/events
    const sessionMatch = /^\/sessions\/([^/]+)(\/prompts|\/events)?$/.exec(pathname);
    if (sessionMatch !== null) {
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(sessionMatch[1]!);
      } catch {
        throw new BadRequestError("Malformed session identifier.");
      }
      const subRoute = sessionMatch[2] ?? "";

      // GET /sessions/:id — Session page
      if (method === "GET" && subRoute === "") {
        const snapshot = sessions.getSession(sessionId);
        const nonce = createNonce();
        const html = renderSessionPage({
          session: snapshot,
          sessions: sessions.listSessions(),
          nonce,
        });
        sendHtml(res, 200, html, nonce);
        return;
      }

      // POST /sessions/:id/prompts — Submit prompt (optional requestId)
      if (method === "POST" && subRoute === "/prompts") {
        const body = await parseFormOrJson(req);
        const prompt = body.prompt ?? "";
        const requestId = body.requestId;
        try {
          const result = sessions.submitPrompt(
            sessionId,
            prompt,
            requestId !== undefined ? { requestId } : undefined,
          );
          if (acceptsJson(req)) {
            sendJson(res, result.deduplicated ? 200 : 201, result);
          } else {
            applySecurityHeaders(res);
            res.statusCode = 303;
            res.setHeader("Location", `/sessions/${encodeURIComponent(sessionId)}`);
            res.end();
          }
          return;
        } catch (error) {
          if (error instanceof InvalidPromptError) {
            if (acceptsJson(req)) {
              sendJson(res, 400, { error: error.message });
              return;
            }
            const snapshot = sessions.getSession(sessionId);
            const nonce = createNonce();
            sendHtml(
              res,
              400,
              renderSessionPage({
                session: snapshot,
                sessions: sessions.listSessions(),
                nonce,
                errorMessage: error.message,
              }),
              nonce,
            );
            return;
          }
          if (error instanceof DuplicateRequestConflictError) {
            if (acceptsJson(req)) {
              sendJson(res, 409, {
                error: error.message,
                code: "DUPLICATE_REQUEST_CONFLICT",
                requestId: error.requestId,
                existingRunId: error.existingRunId,
              });
              return;
            }
            const snapshot = sessions.getSession(sessionId);
            const nonce = createNonce();
            sendHtml(
              res,
              409,
              renderSessionPage({
                session: snapshot,
                sessions: sessions.listSessions(),
                nonce,
                errorMessage: error.message,
              }),
              nonce,
            );
            return;
          }
          throw error;
        }
      }

      // GET /sessions/:id/events — SSE stream with Last-Event-ID replay and session.snapshot fallback
      if (method === "GET" && subRoute === "/events") {
        // Validate session existence before flushing SSE headers so unknown sessions return 404.
        sessions.getSession(sessionId);
        const lastEventId = getHeaderString(req.headers["last-event-id"]);

        applySecurityHeaders(res);
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders();

        const unsubscribe = sessions.subscribe(
          sessionId,
          (event: SessionEvent) => {
            writeSseEvent(res, event.type, event, event.seq);
          },
          { lastEventId },
        );

        const heartbeat = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(": keepalive\n\n");
          }
        }, SSE_HEARTBEAT_MS);
        heartbeat.unref();

        let cleanedUp = false;
        const cleanup = (): void => {
          if (cleanedUp) {
            return;
          }
          cleanedUp = true;
          clearInterval(heartbeat);
          unsubscribe();
          activeSseCleanups.delete(cleanup);
          if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
        };

        activeSseCleanups.add(cleanup);
        req.on("close", cleanup);
        res.on("close", cleanup);
        res.on("error", cleanup);
        return;
      }
    }

    // 404 fallback
    if (acceptsJson(req)) {
      sendJson(res, 404, { error: "Not found." });
      return;
    }
    const nonce = createNonce();
    sendHtml(
      res,
      404,
      renderErrorPage({
        status: 404,
        title: "Not Found",
        message: "The requested page does not exist.",
        nonce,
        sessions: sessions.listSessions(),
      }),
      nonce,
    );
  }

  return {
    async start(): Promise<WebServerAddress> {
      if (server !== undefined && boundAddress !== undefined) {
        return boundAddress;
      }

      const httpServer = http.createServer((req, res) => {
        void handleRequest(req, res).catch((error) => {
          if (res.headersSent) {
            if (!res.writableEnded) {
              res.end();
            }
            return;
          }

          if (error instanceof SessionNotFoundError) {
            if (acceptsJson(req)) {
              sendJson(res, 404, { error: "Session not found." });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              404,
              renderErrorPage({
                status: 404,
                title: "Session Not Found",
                message: "The requested session does not exist.",
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (error instanceof RunNotFoundError) {
            if (acceptsJson(req)) {
              sendJson(res, 404, { error: "Run not found." });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              404,
              renderErrorPage({
                status: 404,
                title: "Run Not Found",
                message: "The requested run does not exist.",
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (
            error instanceof DuplicateRequestConflictError ||
            error instanceof InvalidRunTransitionError
          ) {
            if (acceptsJson(req)) {
              sendJson(res, 409, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              409,
              renderErrorPage({
                status: 409,
                title: "Conflict",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (error instanceof PayloadTooLargeError) {
            if (acceptsJson(req)) {
              sendJson(res, 413, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              413,
              renderErrorPage({
                status: 413,
                title: "Payload Too Large",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (error instanceof BadRequestError) {
            if (acceptsJson(req)) {
              sendJson(res, 400, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              400,
              renderErrorPage({
                status: 400,
                title: "Bad Request",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (acceptsJson(req)) {
            sendJson(res, 500, { error: "Internal server error." });
            return;
          }
          const nonce = createNonce();
          sendHtml(
            res,
            500,
            renderErrorPage({
              status: 500,
              title: "Internal Server Error",
              message: "An unexpected error occurred while processing the request.",
              nonce,
            }),
            nonce,
          );
        });
      });

      await new Promise<void>((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(port, host, () => {
          httpServer.off("error", reject);
          resolve();
        });
      });

      const info = httpServer.address() as AddressInfo;
      server = httpServer;
      boundAddress = {
        host,
        port: info.port,
        url: `http://${host}:${info.port}`,
      };
      return boundAddress;
    },

    async stop(): Promise<void> {
      for (const cleanup of [...activeSseCleanups]) {
        cleanup();
      }
      const current = server;
      server = undefined;
      boundAddress = undefined;
      if (current === undefined) {
        return;
      }
      current.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        current.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    },

    address(): WebServerAddress | undefined {
      return boundAddress;
    },

    activeSseCount(): number {
      return activeSseCleanups.size;
    },
  };
}
