import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CsrfError,
  NotAdmittedError,
  SESSION_COOKIE_NAME,
  UnauthorizedError,
  parseCookieHeader,
  type AuthenticatedSession,
  type IdentityStore,
} from "../identity/index.ts";
import { defaultRedactor, type Redactor } from "../redaction/index.ts";
import {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidRunTransitionError,
  RunNotFoundError,
  RunOwnershipError,
  SessionNotFoundError,
  TurnOwnershipError,
  type RunSnapshot,
  type SessionEvent,
  type SessionSnapshot,
  type SessionSortDir,
  type SessionSortField,
  type SessionStore,
  type SessionSummary,
  type TurnSnapshot,
} from "../sessions/index.ts";
import {
  renderErrorPage,
  renderHomePage,
  renderLoginPage,
  renderSessionPage,
} from "./templates.ts";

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
  readonly identity: IdentityStore;
  readonly sessions: SessionStore;
  readonly host?: string;
  readonly port?: number;
  readonly sseAuthCheckIntervalMs?: number;
  readonly redactor?: Redactor;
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
const DEFAULT_SSE_AUTH_CHECK_MS = 1_000;
const OAUTH_STATE_COOKIE_NAME = "archon_oauth_state";

function buildSessionCookie(cookieValue: string): string {
  return `${SESSION_COOKIE_NAME}=${cookieValue}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`;
}

function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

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

function redactTurnForDisplay(turn: TurnSnapshot, redactor: Redactor): TurnSnapshot {
  return {
    ...turn,
    content: redactor.redactForDisplay(turn.content),
  };
}

function redactRunForDisplay(run: RunSnapshot, redactor: Redactor): RunSnapshot {
  return {
    ...run,
    prompt: redactor.redactForDisplay(run.prompt),
    ...(run.pendingQuestion !== undefined
      ? {
          pendingQuestion: {
            ...run.pendingQuestion,
            prompt: redactor.redactForDisplay(run.pendingQuestion.prompt),
          },
        }
      : {}),
    ...(run.answer !== undefined
      ? { answer: redactor.redactForDisplay(run.answer) }
      : {}),
    ...(run.errorMessage !== undefined
      ? { errorMessage: redactor.redactForDisplay(run.errorMessage) }
      : {}),
  };
}

function redactSessionSummaryForDisplay(
  summary: SessionSummary,
  redactor: Redactor,
): SessionSummary {
  return {
    ...summary,
    title: redactor.redactForDisplay(summary.title),
    repository:
      summary.repository !== null
        ? redactor.redactForDisplay(summary.repository)
        : null,
  };
}

function redactSnapshotForDisplay(
  snapshot: SessionSnapshot,
  redactor: Redactor,
): SessionSnapshot {
  return {
    ...snapshot,
    title: redactor.redactForDisplay(snapshot.title),
    repository:
      snapshot.repository !== null
        ? redactor.redactForDisplay(snapshot.repository)
        : null,
    turns: snapshot.turns.map((turn) => redactTurnForDisplay(turn, redactor)),
    runs: snapshot.runs.map((run) => redactRunForDisplay(run, redactor)),
  };
}

function redactEventForDisplay(event: SessionEvent, redactor: Redactor): SessionEvent {
  switch (event.type) {
    case "session.snapshot":
      return {
        ...event,
        snapshot: redactSnapshotForDisplay(event.snapshot, redactor),
      };
    case "run.queued":
      return {
        ...event,
        userTurn: redactTurnForDisplay(event.userTurn, redactor),
        assistantTurn: redactTurnForDisplay(event.assistantTurn, redactor),
        run: redactRunForDisplay(event.run, redactor),
      };
    case "run.status":
      return {
        ...event,
        ...(event.errorMessage !== undefined
          ? { errorMessage: redactor.redactForDisplay(event.errorMessage) }
          : {}),
        ...(event.pendingQuestion !== undefined
          ? {
              pendingQuestion: {
                ...event.pendingQuestion,
                prompt: redactor.redactForDisplay(event.pendingQuestion.prompt),
              },
            }
          : {}),
        run: redactRunForDisplay(event.run, redactor),
      };
    case "assistant.delta":
      return {
        ...event,
        delta: redactor.redactForDisplay(event.delta),
        content: redactor.redactForDisplay(event.content),
      };
    case "agent.note":
      return {
        ...event,
        turn: redactTurnForDisplay(event.turn, redactor),
      };
    case "turn.claimed":
      return event;
  }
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
  const { identity, sessions } = options;
  const host = assertSafeBindHost(options.host ?? DEFAULT_HOST);
  const port = options.port ?? DEFAULT_PORT;
  const sseAuthCheckIntervalMs = options.sseAuthCheckIntervalMs ?? DEFAULT_SSE_AUTH_CHECK_MS;
  const redactor: Redactor = options.redactor ?? defaultRedactor;

  const activeSseCleanups = new Set<() => void>();
  let server: Server | undefined;
  let boundAddress: WebServerAddress | undefined;

  function sendNotAdmitted(req: IncomingMessage, res: ServerResponse): void {
    if (acceptsJson(req) || (req.method ?? "GET").toUpperCase() !== "GET") {
      sendJson(res, 403, { error: "not admitted" });
      return;
    }
    const nonce = createNonce();
    sendHtml(
      res,
      403,
      renderLoginPage({
        nonce,
        authMode: identity.authMode,
        notAdmitted: true,
      }),
      nonce,
    );
  }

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

    // GET /login — Public sign-in page
    if (method === "GET" && pathname === "/login") {
      const nonce = createNonce();
      const notAdmitted = requestUrl.searchParams.get("error") === "not_admitted";
      sendHtml(
        res,
        notAdmitted ? 403 : 200,
        renderLoginPage({
          nonce,
          authMode: identity.authMode,
          standinProfiles: identity.getStandinProfiles(),
          notAdmitted,
        }),
        nonce,
      );
      return;
    }

    // GET /auth/github — Begin GitHub OAuth flow
    if (method === "GET" && pathname === "/auth/github") {
      applySecurityHeaders(res);
      if (identity.authMode !== "github") {
        res.statusCode = 302;
        res.setHeader("Location", "/login");
        res.end();
        return;
      }
      const state = randomBytes(16).toString("base64url");
      res.setHeader(
        "Set-Cookie",
        `${OAUTH_STATE_COOKIE_NAME}=${state}; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=300`,
      );
      res.statusCode = 302;
      res.setHeader("Location", identity.getGitHubAuthorizeUrl(state));
      res.end();
      return;
    }

    // GET /auth/callback — Complete GitHub OAuth (or stand-in code callback)
    if (method === "GET" && pathname === "/auth/callback") {
      const code = requestUrl.searchParams.get("code") ?? "";
      if (identity.authMode === "github") {
        const state = requestUrl.searchParams.get("state") ?? "";
        const cookies = parseCookieHeader(req.headers.cookie);
        const expectedState = cookies.get(OAUTH_STATE_COOKIE_NAME);
        if (!state || !expectedState || state !== expectedState) {
          throw new UnauthorizedError("Invalid OAuth state.");
        }
      }
      try {
        const profile = await identity.verifyGitHubOAuthCode(code);
        const { cookieValue } = await identity.createBrowserSession(profile);
        applySecurityHeaders(res);
        res.setHeader("Set-Cookie", [
          buildSessionCookie(cookieValue),
          `${OAUTH_STATE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=0`,
        ]);
        res.statusCode = 303;
        res.setHeader("Location", "/");
        res.end();
        return;
      } catch (error) {
        if (error instanceof NotAdmittedError) {
          sendNotAdmitted(req, res);
          return;
        }
        throw error;
      }
    }

    // POST /auth/standin — Stand-in sign-in (disabled in live GitHub OAuth mode)
    if (method === "POST" && pathname === "/auth/standin") {
      if (identity.authMode !== "standin") {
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
            message: "Stand-in authentication is disabled.",
            nonce,
          }),
          nonce,
        );
        return;
      }

      const body = await parseFormOrJson(req);
      const account = body.account ?? body.githubId ?? body.code ?? "";
      try {
        const profile = await identity.verifyGitHubOAuthCode(account);
        const { cookieValue, session } = await identity.createBrowserSession(profile);
        if (acceptsJson(req)) {
          res.setHeader("Set-Cookie", buildSessionCookie(cookieValue));
          sendJson(res, 200, { member: session.member, csrfToken: session.csrfToken });
          return;
        }
        applySecurityHeaders(res);
        res.setHeader("Set-Cookie", buildSessionCookie(cookieValue));
        res.statusCode = 303;
        res.setHeader("Location", "/");
        res.end();
        return;
      } catch (error) {
        if (error instanceof NotAdmittedError) {
          if (acceptsJson(req)) {
            sendJson(res, 403, { error: "not admitted" });
            return;
          }
          const nonce = createNonce();
          sendHtml(
            res,
            403,
            renderLoginPage({
              nonce,
              authMode: identity.authMode,
              notAdmitted: true,
            }),
            nonce,
          );
          return;
        }
        throw error;
      }
    }

    // All remaining routes require an authenticated, currently admitted member
    let auth: AuthenticatedSession;
    try {
      auth = await identity.verifyRequestCookie(req.headers.cookie);
    } catch (error) {
      const isApiOrSse =
        method !== "GET" || acceptsJson(req) || pathname.endsWith("/events");
      if (error instanceof NotAdmittedError) {
        if (isApiOrSse) {
          sendJson(res, 403, { error: "not admitted" });
          return;
        }
        const nonce = createNonce();
        sendHtml(
          res,
          403,
          renderLoginPage({
            nonce,
            authMode: identity.authMode,
            notAdmitted: true,
          }),
          nonce,
        );
        return;
      }
      if (error instanceof UnauthorizedError) {
        if (isApiOrSse) {
          sendJson(res, 401, { error: "Authentication required." });
          return;
        }
        applySecurityHeaders(res);
        res.statusCode = 302;
        res.setHeader("Location", "/login");
        res.end();
        return;
      }
      throw error;
    }

    // POST /logout — CSRF-protected sign-out ending only this browser session
    if (method === "POST" && pathname === "/logout") {
      const body = await parseFormOrJson(req);
      const csrfToken =
        body.csrfToken ?? getHeaderString(req.headers["x-csrf-token"]);
      try {
        identity.verifyCsrfToken(auth, csrfToken);
      } catch (error) {
        if (error instanceof CsrfError) {
          if (acceptsJson(req)) {
            sendJson(res, 403, { error: error.message });
            return;
          }
          const nonce = createNonce();
          sendHtml(
            res,
            403,
            renderErrorPage({
              status: 403,
              title: "Forbidden",
              message: error.message,
              nonce,
              sessions: await sessions.listSessions(),
              auth,
            }),
            nonce,
          );
          return;
        }
        throw error;
      }

      await identity.destroyBrowserSession(auth.sessionId);
      res.setHeader("Set-Cookie", buildClearSessionCookie());
      if (acceptsJson(req)) {
        sendJson(res, 200, { ok: true });
        return;
      }
      applySecurityHeaders(res);
      res.statusCode = 303;
      res.setHeader("Location", "/login");
      res.end();
      return;
    }

    // GET / — Home page with URL-backed creator/participant filters and sort
    if (method === "GET" && pathname === "/") {
      const rawCreator = requestUrl.searchParams.get("creator")?.trim() ?? "";
      const rawParticipant = requestUrl.searchParams.get("participant")?.trim() ?? "";
      const creator =
        rawCreator.toLowerCase() === "me" ? auth.member.githubId : rawCreator;
      const participant =
        rawParticipant.toLowerCase() === "me" ? auth.member.githubId : rawParticipant;

      const rawSort = requestUrl.searchParams.get("sort")?.trim().toLowerCase() ?? "";
      const sort: SessionSortField =
        rawSort === "created" || rawSort === "title" || rawSort === "updated"
          ? rawSort
          : "updated";

      const rawDir = requestUrl.searchParams.get("dir")?.trim().toLowerCase() ?? "";
      const dir: SessionSortDir =
        rawDir === "asc" || rawDir === "desc"
          ? rawDir
          : sort === "title"
            ? "asc"
            : "desc";

      const filteredSessions = await sessions.listSessions({
        ...(creator.length > 0 ? { creator } : {}),
        ...(participant.length > 0 ? { participant } : {}),
        sort,
        dir,
      });
      const sidebarSessions = await sessions.listSessions();
      const members = await identity.listMembers({ includeRevoked: true });

      const nonce = createNonce();
      const html = renderHomePage({
        sessions: filteredSessions.map((s) => redactSessionSummaryForDisplay(s, redactor)),
        sidebarSessions: sidebarSessions.map((s) => redactSessionSummaryForDisplay(s, redactor)),
        members,
        filters: { creator, participant, sort, dir },
        nonce,
        auth,
        redactor,
      });
      sendHtml(res, 200, html, nonce);
      return;
    }

    // POST /sessions — Create session with authenticated creator as initial turn holder (303)
    if (method === "POST" && pathname === "/sessions") {
      const body = await parseFormOrJson(req);
      const created = await sessions.createSession(
        auth.member,
        body.title !== undefined ? { title: body.title } : undefined,
      );
      applySecurityHeaders(res);
      res.statusCode = 303;
      res.setHeader("Location", `/sessions/${encodeURIComponent(created.id)}`);
      res.end();
      return;
    }

    // POST /sessions/:id/turn/claim — Claim turn for authenticated member
    const claimTurnMatch = /^\/sessions\/([^/]+)\/turn\/claim$/.exec(pathname);
    if (claimTurnMatch !== null && method === "POST") {
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(claimTurnMatch[1]!);
      } catch {
        throw new BadRequestError("Malformed session identifier.");
      }
      const updated = await sessions.claimTurn(sessionId, auth.member);
      if (acceptsJson(req)) {
        sendJson(res, 200, { session: updated });
      } else {
        applySecurityHeaders(res);
        res.statusCode = 303;
        res.setHeader("Location", `/sessions/${encodeURIComponent(sessionId)}`);
        res.end();
      }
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
          updatedRun = await sessions.stopRun(sessionId, runId, auth.member);
        } else if (action === "resume") {
          if (typeof sessions.resumeRun !== "function") {
            throw new Error("Session store does not support resumeRun.");
          }
          updatedRun = await sessions.resumeRun(sessionId, runId, auth.member);
        } else {
          if (typeof sessions.answerRun !== "function") {
            throw new Error("Session store does not support answerRun.");
          }
          const body = await parseFormOrJson(req);
          updatedRun = await sessions.answerRun(sessionId, runId, auth.member, body.answer ?? "");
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
        if (error instanceof RunOwnershipError) {
          if (acceptsJson(req)) {
            sendJson(res, 403, {
              error: error.message,
              code: "RUN_OWNERSHIP_REQUIRED",
              authorId: error.authorId,
            });
            return;
          }
          const snapshot = await sessions.getSession(sessionId);
          const nonce = createNonce();
          sendHtml(
            res,
            403,
            renderSessionPage({
              session: snapshot,
              sessions: await sessions.listSessions(),
              nonce,
              auth,
              errorMessage: error.message,
            }),
            nonce,
          );
          return;
        }
        if (error instanceof InvalidPromptError) {
          if (acceptsJson(req)) {
            sendJson(res, 400, { error: error.message });
            return;
          }
          const snapshot = await sessions.getSession(sessionId);
          const nonce = createNonce();
          sendHtml(
            res,
            400,
            renderSessionPage({
              session: snapshot,
              sessions: await sessions.listSessions(),
              nonce,
              auth,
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
          const snapshot = await sessions.getSession(sessionId);
          const nonce = createNonce();
          sendHtml(
            res,
            409,
            renderSessionPage({
              session: snapshot,
              sessions: await sessions.listSessions(),
              nonce,
              auth,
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
        const snapshot = await sessions.getSession(sessionId);
        const nonce = createNonce();
        const html = renderSessionPage({
          session: redactSnapshotForDisplay(snapshot, redactor),
          sessions: (await sessions.listSessions()).map((s) =>
            redactSessionSummaryForDisplay(s, redactor),
          ),
          nonce,
          auth,
          redactor,
        });
        sendHtml(res, 200, html, nonce);
        return;
      }

      // POST /sessions/:id/prompts — Submit prompt (turn holder only, authenticated actor)
      if (method === "POST" && subRoute === "/prompts") {
        const body = await parseFormOrJson(req);
        const prompt = body.prompt ?? "";
        const requestId = body.requestId;
        try {
          const result = await sessions.submitPrompt(
            sessionId,
            auth.member,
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
          if (error instanceof TurnOwnershipError) {
            if (acceptsJson(req)) {
              sendJson(res, 403, {
                error: error.message,
                code: "TURN_OWNERSHIP_REQUIRED",
                turnHolderId: error.turnHolderId,
              });
              return;
            }
            const snapshot = await sessions.getSession(sessionId);
            const nonce = createNonce();
            sendHtml(
              res,
              403,
              renderSessionPage({
                session: snapshot,
                sessions: await sessions.listSessions(),
                nonce,
                auth,
                errorMessage: error.message,
              }),
              nonce,
            );
            return;
          }
          if (error instanceof InvalidPromptError) {
            if (acceptsJson(req)) {
              sendJson(res, 400, { error: error.message });
              return;
            }
            const snapshot = await sessions.getSession(sessionId);
            const nonce = createNonce();
            sendHtml(
              res,
              400,
              renderSessionPage({
                session: snapshot,
                sessions: await sessions.listSessions(),
                nonce,
                auth,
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
            const snapshot = await sessions.getSession(sessionId);
            const nonce = createNonce();
            sendHtml(
              res,
              409,
              renderSessionPage({
                session: snapshot,
                sessions: await sessions.listSessions(),
                nonce,
                auth,
                errorMessage: error.message,
              }),
              nonce,
            );
            return;
          }
          throw error;
        }
      }

      // GET /sessions/:id/events — SSE stream with Last-Event-ID replay, session.snapshot fallback, and live admission checks
      if (method === "GET" && subRoute === "/events") {
        // Validate session existence before flushing SSE headers so unknown sessions return 404.
        await sessions.getSession(sessionId);
        const lastEventId = getHeaderString(req.headers["last-event-id"]);

        applySecurityHeaders(res);
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders();

        let cleanedUp = false;
        let unsubscribe: (() => void) | undefined;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let authCheckTimer: ReturnType<typeof setInterval> | undefined;

        const cleanup = (): void => {
          if (cleanedUp) {
            return;
          }
          cleanedUp = true;
          if (heartbeat !== undefined) {
            clearInterval(heartbeat);
          }
          if (authCheckTimer !== undefined) {
            clearInterval(authCheckTimer);
          }
          if (unsubscribe !== undefined) {
            unsubscribe();
          }
          activeSseCleanups.delete(cleanup);
          if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
        };

        let pendingWrite: Promise<void> = Promise.resolve();
        const enqueueAuthorizedWrite = (event: SessionEvent): void => {
          if (cleanedUp) {
            return;
          }
          pendingWrite = pendingWrite.then(async () => {
            if (cleanedUp) {
              return;
            }
            const active = await identity.isSessionActive(auth.sessionId, auth.member.githubId);
            if (!active) {
              cleanup();
              return;
            }
            if (!cleanedUp) {
              const safeEvent = redactEventForDisplay(event, redactor);
              writeSseEvent(res, safeEvent.type, safeEvent, safeEvent.seq);
            }
          });
        };

        unsubscribe = sessions.subscribe(
          sessionId,
          (event: SessionEvent) => {
            enqueueAuthorizedWrite(event);
          },
          { lastEventId },
        );

        heartbeat = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(": keepalive\n\n");
          }
        }, SSE_HEARTBEAT_MS);
        heartbeat.unref();

        authCheckTimer = setInterval(() => {
          if (cleanedUp) {
            return;
          }
          pendingWrite = pendingWrite.then(async () => {
            if (cleanedUp) {
              return;
            }
            const active = await identity.isSessionActive(auth.sessionId, auth.member.githubId);
            if (!active) {
              cleanup();
            }
          });
        }, sseAuthCheckIntervalMs);
        authCheckTimer.unref();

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
        sessions: await sessions.listSessions(),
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

          if (error instanceof UnauthorizedError) {
            if (acceptsJson(req)) {
              sendJson(res, 401, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              401,
              renderErrorPage({
                status: 401,
                title: "Unauthorized",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (error instanceof NotAdmittedError) {
            sendNotAdmitted(req, res);
            return;
          }

          if (error instanceof TurnOwnershipError || error instanceof RunOwnershipError) {
            if (acceptsJson(req)) {
              sendJson(res, 403, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              403,
              renderErrorPage({
                status: 403,
                title: "Forbidden",
                message: error.message,
                nonce,
              }),
              nonce,
            );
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
