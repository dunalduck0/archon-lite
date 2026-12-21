import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage as Http1Request, type Server as Http1Server, type ServerResponse as Http1Response } from "node:http";
import http2, { type Http2ServerRequest, type Http2ServerResponse, type Http2SecureServer, type ServerHttp2Session } from "node:http2";
import type https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import {
  AdmissionLimitError,
  CsrfError,
  DEVICE_FLOW_COOKIE_NAME,
  IdentityOwnerError,
  InvalidAdmissionCapError,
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
  InvalidSessionQueryError,
  RunNotFoundError,
  RunOwnershipError,
  SessionNotFoundError,
  TurnOwnershipError,
  type PullRequestRecord,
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
import {
  RAW_IMAGE_CSP,
  extractRawArtifactRequest,
  renderArtifactViewerPage,
} from "./viewer.ts";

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

export class InvalidTlsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTlsConfigError";
  }
}

type IncomingMessage = Http1Request | Http2ServerRequest;
type ServerResponse = Http1Response | Http2ServerResponse;
type Server = Http1Server | Http2SecureServer;

export interface WebServerTlsConfig {
  readonly cert: string | Buffer;
  readonly key: string | Buffer;
}

function validateTlsConfig(tlsConfig: WebServerTlsConfig): void {
  const certEmpty =
    typeof tlsConfig.cert === "string"
      ? tlsConfig.cert.trim().length === 0
      : tlsConfig.cert.byteLength === 0;
  const keyEmpty =
    typeof tlsConfig.key === "string"
      ? tlsConfig.key.trim().length === 0
      : tlsConfig.key.byteLength === 0;
  if (certEmpty || keyEmpty) {
    throw new InvalidTlsConfigError(
      "TLS configuration requires non-empty certificate and private key material.",
    );
  }
  try {
    tls.createSecureContext({ cert: tlsConfig.cert, key: tlsConfig.key });
  } catch {
    throw new InvalidTlsConfigError(
      "Invalid TLS certificate or private key configuration; refusing to start or downgrade to HTTP.",
    );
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
  readonly tls?: WebServerTlsConfig;
  readonly sseAuthCheckIntervalMs?: number;
  readonly redactor?: Redactor;
  readonly verifyIsolation?: () => Promise<void>;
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

function buildSessionCookie(cookieValue: string, secure: boolean): string {
  return `${SESSION_COOKIE_NAME}=${cookieValue}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure ? "; Secure" : ""}`;
}

function buildClearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

function buildDeviceFlowCookie(binding: string, secure: boolean): string {
  return `${DEVICE_FLOW_COOKIE_NAME}=${binding}; HttpOnly; SameSite=Lax; Path=/auth/device; Max-Age=900${secure ? "; Secure" : ""}`;
}

function buildClearDeviceFlowCookie(secure: boolean): string {
  return `${DEVICE_FLOW_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/auth/device; Max-Age=0${secure ? "; Secure" : ""}`;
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

function applySecurityHeaders(
  res: ServerResponse,
  nonce?: string,
  options?: { readonly allowSrcdocFrame?: boolean },
): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (nonce !== undefined) {
    const frameDirective = options?.allowSrcdocFrame ? "; frame-src 'self'" : "";
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'self'; connect-src 'self'; img-src 'self' https://avatars.githubusercontent.com${frameDirective}; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`,
    );
  }
}

function sendHtml(
  res: ServerResponse,
  status: number,
  html: string,
  nonce: string,
  options?: { readonly allowSrcdocFrame?: boolean },
): void {
  applySecurityHeaders(res, nonce, options);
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
    ...(run.waitingMessage !== undefined
      ? { waitingMessage: redactor.redactForDisplay(run.waitingMessage) }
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
    ...(summary.pullRequests !== undefined
      ? {
          pullRequests: summary.pullRequests.map((pr) =>
            redactPullRequestForDisplay(pr, redactor),
          ),
        }
      : {}),
  };
}

function redactPullRequestForDisplay(
  pr: PullRequestRecord,
  redactor: Redactor,
): PullRequestRecord {
  return {
    ...pr,
    title: redactor.redactForDisplay(pr.title),
    url: pr.url !== null ? redactor.redactForDisplay(pr.url) : null,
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
    ...(snapshot.pullRequests !== undefined
      ? {
          pullRequests: snapshot.pullRequests.map((pr) =>
            redactPullRequestForDisplay(pr, redactor),
          ),
        }
      : {}),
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
    case "pr.updated":
      return {
        ...event,
        pullRequest: redactPullRequestForDisplay(event.pullRequest, redactor),
      };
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
  writeSseChunk(res, `${idPrefix}event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function writeSseChunk(res: ServerResponse, chunk: string): void {
  const write: (chunk: string) => boolean = res.write.bind(res);
  write(chunk);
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
  const tlsConfig = options.tls;
  if (tlsConfig !== undefined) {
    validateTlsConfig(tlsConfig);
  }
  const isTls = tlsConfig !== undefined;
  const protocol = isTls ? "https" : "http";
  const sseAuthCheckIntervalMs = options.sseAuthCheckIntervalMs ?? DEFAULT_SSE_AUTH_CHECK_MS;
  const redactor: Redactor = options.redactor ?? defaultRedactor;

  const activeSseCleanups = new Set<() => void>();
  let server: Server | https.Server | undefined;
  const http2Sessions = new Set<ServerHttp2Session>();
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
    const requestUrl = new URL(req.url ?? "/", `${protocol}://${req.headers.host ?? host}`);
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
            auth: await identity.verifyRequestCookie(req.headers.cookie).catch(() => undefined),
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
          notAdmitted,
        }),
        nonce,
      );
      return;
    }

    // POST /auth/device/start — Begin GitHub OAuth Device Flow
    if (method === "POST" && pathname === "/auth/device/start") {
      let grant: "signin" | "github" | "copilot" | "all" = "all";
      const contentLength = Number(req.headers["content-length"] ?? "0");
      if (contentLength > 0 || req.headers["transfer-encoding"] !== undefined) {
        const body = await parseFormOrJson(req);
        const rawGrant = (body.grant ?? "").trim().toLowerCase();
        if (
          rawGrant === "signin" ||
          rawGrant === "github" ||
          rawGrant === "copilot" ||
          rawGrant === "all"
        ) {
          grant = rawGrant;
        } else if (rawGrant.length > 0) {
          throw new BadRequestError(`Unsupported grant "${rawGrant}".`);
        }
      }
      const browserBinding = randomBytes(16).toString("base64url");
      const started = await identity.startDeviceFlow(browserBinding, grant);
      res.setHeader("Set-Cookie", buildDeviceFlowCookie(browserBinding, isTls));
      sendJson(res, 200, {
        flowId: started.flowId,
        grant: started.grant,
        verificationUri: started.verificationUri,
        userCode: started.userCode,
        expiresIn: started.expiresIn,
        interval: started.interval,
      });
      return;
    }

    // POST /auth/device/poll — Poll GitHub OAuth Device Flow completion
    if (method === "POST" && pathname === "/auth/device/poll") {
      const body = await parseFormOrJson(req);
      const flowId = (body.flowId ?? "").trim();
      if (flowId.length === 0) {
        throw new BadRequestError("flowId is required.");
      }
      const cookies = parseCookieHeader(req.headers.cookie);
      const browserBinding = cookies.get(DEVICE_FLOW_COOKIE_NAME);
      const result = await identity.pollDeviceFlow(flowId, browserBinding);
      if (result.status === "authorized") {
        res.setHeader("Set-Cookie", [
          buildSessionCookie(result.cookieValue, isTls),
          buildClearDeviceFlowCookie(isTls),
        ]);
        sendJson(res, 200, {
          status: "authorized",
          member: result.session.member,
          grant: result.grant,
          githubGranted: result.githubGranted,
          copilotGranted: result.copilotGranted,
          redirectTo: "/",
        });
        return;
      }
      if (result.status === "not_admitted") {
        res.setHeader("Set-Cookie", buildClearDeviceFlowCookie(isTls));
        sendJson(res, 403, { status: "not_admitted", error: "not admitted" });
        return;
      }
      if (result.status === "expired" || result.status === "denied") {
        res.setHeader("Set-Cookie", buildClearDeviceFlowCookie(isTls));
        sendJson(res, 200, { status: result.status });
        return;
      }
      sendJson(res, 200, { status: result.status, interval: result.interval });
      return;
    }

    // All remaining routes require an authenticated, currently admitted member
    const rawPathname = (req.url ?? "/").split("#")[0]?.split("?")[0] ?? "/";
    let auth: AuthenticatedSession;
    try {
      auth = await identity.verifyRequestCookie(req.headers.cookie);
    } catch (error) {
      const isApiOrSseOrViewer =
        method !== "GET" ||
        acceptsJson(req) ||
        pathname === "/events" ||
        pathname.endsWith("/events") ||
        /^\/sessions\/[^/]+\/files(?:\/|$)/.test(rawPathname);
      if (error instanceof NotAdmittedError) {
        if (isApiOrSseOrViewer) {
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
        if (isApiOrSseOrViewer) {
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

    // GET /api/credentials — Independent credential presence for current user (boolean metadata only)
    if (method === "GET" && pathname === "/api/credentials") {
      const status = await identity.getCredentialStatus(auth.member.githubId);
      sendJson(res, 200, { credentials: status });
      return;
    }

    // POST /api/credentials/revoke — Independently revoke githubToken or copilotToken for current user
    if (method === "POST" && pathname === "/api/credentials/revoke") {
      const body = await parseFormOrJson(req);
      const csrfToken =
        typeof body._csrf === "string"
          ? body._csrf
          : typeof body.csrfToken === "string"
            ? body.csrfToken
            : getHeaderString(req.headers["x-csrf-token"]);
      identity.verifyCsrfToken(auth, csrfToken);
      const kind = (typeof body.kind === "string" ? body.kind : "").trim();
      if (kind !== "githubToken" && kind !== "copilotToken") {
        throw new BadRequestError('kind must be "githubToken" or "copilotToken".');
      }
      await identity.revokeCredential(auth.member.githubId, kind);
      const status = await identity.getCredentialStatus(auth.member.githubId);
      sendJson(res, 200, { revoked: kind, credentials: status });
      return;
    }

    // GET /events — Admitted Home SSE stream for live session status and PR mark updates
    if (method === "GET" && pathname === "/events") {
      applySecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      if (req.httpVersionMajor < 2) res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      writeSseChunk(res, ": connected\n\n");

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
      // Home has no replay cursor across page loads/reconnects. Seed the live
      // stream with current records to close the SSR-to-subscribe gap.
      pendingWrite = pendingWrite.then(async () => {
        const summaries = await sessions.listSessions();
        const active = await identity.isSessionActive(auth.sessionId, auth.member.githubId);
        if (!active) {
          cleanup();
          return;
        }
        if (!cleanedUp) {
          writeSseEvent(res, "home.snapshot", {
            sessions: summaries.map((summary) => ({
              id: summary.id,
              pullRequests: (summary.pullRequests ?? []).map((pr) => redactPullRequestForDisplay(pr, redactor)),
            })),
          });
        }
      }).catch(cleanup);
      const enqueueAuthorizedWrite = (event: SessionEvent): void => {
        if (cleanedUp) {
          return;
        }
        if (event.type !== "pr.updated" && event.type !== "run.status" && event.type !== "run.queued") {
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

      if (typeof sessions.subscribeAll === "function") {
        unsubscribe = sessions.subscribeAll((event: SessionEvent) => {
          enqueueAuthorizedWrite(event);
        });
      }

      heartbeat = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) {
          writeSseChunk(res, ": keepalive\n\n");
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
      return;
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
      res.setHeader("Set-Cookie", buildClearSessionCookie(isTls));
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

    // POST /api/admin/members — Owner-only CSRF-protected admission & cap management
    if (method === "POST" && pathname === "/api/admin/members") {
      await options.verifyIsolation?.();
      const rawBody = await readBody(req);
      let parsed: Record<string, unknown>;
      const contentType =
        (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (contentType === "application/json") {
        try {
          const val = rawBody.trim().length === 0 ? {} : JSON.parse(rawBody);
          if (val === null || typeof val !== "object" || Array.isArray(val)) {
            throw new BadRequestError("Request body must be a JSON object.");
          }
          parsed = val as Record<string, unknown>;
        } catch (err) {
          if (err instanceof BadRequestError) {
            throw err;
          }
          throw new BadRequestError("Request body must be valid JSON.");
        }
      } else {
        const params = new URLSearchParams(rawBody);
        parsed = Object.fromEntries(params.entries());
      }

      const csrfToken =
        typeof parsed.csrfToken === "string"
          ? parsed.csrfToken
          : getHeaderString(req.headers["x-csrf-token"]);
      try {
        identity.verifyCsrfToken(auth, csrfToken);
      } catch (error) {
        if (error instanceof CsrfError) {
          sendJson(res, 403, { error: error.message });
          return;
        }
        throw error;
      }

      if (auth.member.role !== "owner") {
        sendJson(res, 403, { error: "Only the owner can manage members." });
        return;
      }

      const action = typeof parsed.action === "string" ? parsed.action.trim() : "";
      if (action === "admit") {
        const githubId =
          typeof parsed.githubId === "string"
            ? parsed.githubId.trim()
            : typeof parsed.githubId === "number" && Number.isInteger(parsed.githubId)
              ? String(parsed.githubId)
              : "";
        const login = typeof parsed.login === "string" ? parsed.login.trim() : "";
        const avatarUrl =
          typeof parsed.avatarUrl === "string" ? parsed.avatarUrl.trim() : "";
        if (!/^\d+$/.test(githubId) || login.length === 0) {
          throw new BadRequestError("admit requires a numeric githubId and non-empty login.");
        }
        const member = await identity.admitMember(auth.member.githubId, {
          githubId,
          login,
          avatarUrl,
        });
        const [cap, members] = await Promise.all([
          identity.getAdmissionCap(),
          identity.listMembers({ includeRevoked: true }),
        ]);
        sendJson(res, 200, { member, cap, members });
        return;
      }

      if (action === "revoke") {
        const githubId =
          typeof parsed.githubId === "string"
            ? parsed.githubId.trim()
            : typeof parsed.githubId === "number" && Number.isInteger(parsed.githubId)
              ? String(parsed.githubId)
              : "";
        if (githubId.length === 0) {
          throw new BadRequestError("revoke requires githubId.");
        }
        const member = await identity.revokeAdmission(auth.member.githubId, githubId);
        const [cap, members] = await Promise.all([
          identity.getAdmissionCap(),
          identity.listMembers({ includeRevoked: true }),
        ]);
        sendJson(res, 200, { member, cap, members });
        return;
      }

      if (action === "setCap") {
        const rawCap = parsed.cap;
        const cap =
          typeof rawCap === "number"
            ? rawCap
            : typeof rawCap === "string" && rawCap.trim().length > 0
              ? Number(rawCap.trim())
              : NaN;
        if (!Number.isInteger(cap)) {
          throw new BadRequestError("setCap requires an integer cap between 2 and 10.");
        }
        await identity.setAdmissionCap(auth.member.githubId, cap);
        const [updatedCap, members] = await Promise.all([
          identity.getAdmissionCap(),
          identity.listMembers({ includeRevoked: true }),
        ]);
        sendJson(res, 200, { cap: updatedCap, members });
        return;
      }

      throw new BadRequestError("Invalid action. Expected admit, revoke, or setCap.");
    }

    // POST /sessions — Create session with authenticated creator as initial turn holder (303)
    if (method === "POST" && pathname === "/sessions") {
      await options.verifyIsolation?.();
      const body = await parseFormOrJson(req);
      const createInput: { title?: string; repository?: string } = {};
      if (body.title !== undefined) {
        createInput.title = body.title;
      }
      if (body.repository !== undefined && body.repository.trim().length > 0) {
        const trimmedRepo = body.repository.trim();
        const [ownerSeg, repoSeg] = trimmedRepo.split("/");
        if (
          !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmedRepo) ||
          !ownerSeg ||
          !repoSeg ||
          ownerSeg === "." ||
          ownerSeg === ".." ||
          repoSeg === "." ||
          repoSeg === ".."
        ) {
          throw new BadRequestError(
            'Invalid repository format. Expected "owner/repo" (for example, "octocat/hello-world").',
          );
        }
        createInput.repository = trimmedRepo;
      }
      const created = await sessions.createSession(
        auth.member,
        Object.keys(createInput).length > 0 ? createInput : undefined,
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

    // GET /sessions/:id/files — JSON artifact list for live Files panel refresh
    const filesListMatch = /^\/sessions\/([^/]+)\/files\/?$/.exec(rawPathname);
    if (filesListMatch !== null && method === "GET") {
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(filesListMatch[1]!);
      } catch {
        throw new BadRequestError("Malformed session identifier.");
      }
      const artifacts =
        typeof sessions.listSessionArtifacts === "function"
          ? await sessions.listSessionArtifacts(sessionId)
          : [];
      sendJson(res, 200, { artifacts });
      return;
    }

    // GET /sessions/:id/files/* — Safe new-tab artifact viewer (A-09, ui-v1.0.md §7–8)
    // Inspected against raw req.url BEFORE URL normalization so `..` / `%2e%2e` / NUL cannot be erased.
    if (method === "GET" && /^\/sessions\/[^/]+\/files\//.test(rawPathname)) {
      const parsedArtifactReq = extractRawArtifactRequest(req.url);
      if (parsedArtifactReq === null) {
        if (acceptsJson(req) || requestUrl.searchParams.get("raw") === "1") {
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
            message: "The requested artifact was not found.",
            nonce,
            sessions: await sessions.listSessions(),
            auth,
          }),
          nonce,
        );
        return;
      }

      const { sessionId, virtualPath } = parsedArtifactReq;
      const snapshot = await sessions.getSession(sessionId);
      const artifact =
        typeof sessions.resolveSessionArtifact === "function"
          ? await sessions.resolveSessionArtifact(sessionId, virtualPath)
          : null;

      const isRaw = requestUrl.searchParams.get("raw") === "1";
      if (artifact === null || (isRaw && artifact.entry.kind !== "image")) {
        if (acceptsJson(req) || isRaw) {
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
            message: "The requested artifact was not found.",
            nonce,
            sessions: await sessions.listSessions(),
            auth,
          }),
          nonce,
        );
        return;
      }

      if (isRaw) {
        res.statusCode = 200;
        res.setHeader("Content-Type", artifact.entry.contentType);
        res.setHeader("Content-Security-Policy", RAW_IMAGE_CSP);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Cache-Control", "no-store");
        res.end(artifact.content);
        return;
      }

      const nonce = createNonce();
      const html = renderArtifactViewerPage({
        sessionId,
        sessionTitle: redactor.redactForDisplay(snapshot.title),
        artifact,
        nonce,
      });
      sendHtml(res, 200, html, nonce, { allowSrcdocFrame: true });
      return;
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
        const artifacts =
          typeof sessions.listSessionArtifacts === "function"
            ? await sessions.listSessionArtifacts(sessionId)
            : [];
        const nonce = createNonce();
        const html = renderSessionPage({
          session: redactSnapshotForDisplay(snapshot, redactor),
          sessions: (await sessions.listSessions()).map((s) =>
            redactSessionSummaryForDisplay(s, redactor),
          ),
          artifacts,
          nonce,
          auth,
          redactor,
        });
        sendHtml(res, 200, html, nonce);
        return;
      }

      // POST /sessions/:id/prompts — Submit prompt (turn holder only, authenticated actor)
      if (method === "POST" && subRoute === "/prompts") {
        await options.verifyIsolation?.();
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
        if (req.httpVersionMajor < 2) res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        writeSseChunk(res, ": connected\n\n");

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
            writeSseChunk(res, ": keepalive\n\n");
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
        auth,
      }),
      nonce,
    );
  }

  return {
    async start(): Promise<WebServerAddress> {
      if (server !== undefined && boundAddress !== undefined) {
        return boundAddress;
      }

      const requestListener = (req: IncomingMessage, res: ServerResponse): void => {
        void handleRequest(req, res).catch(async (error) => {
          if (res.headersSent) {
            if (!res.writableEnded) {
              res.end();
            }
            return;
          }

          // Resolve only currently valid membership; never show an avatar or
          // CSRF token for a revoked/anonymous browser, even on an error path.
          const errorAuth = await identity.verifyRequestCookie(req.headers.cookie).catch(() => undefined);
          const renderAuthenticatedError = (options: Parameters<typeof renderErrorPage>[0]): string =>
            renderErrorPage({ ...options, auth: errorAuth });

          if (error instanceof UnauthorizedError) {
            if (acceptsJson(req)) {
              sendJson(res, 401, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              401,
              renderAuthenticatedError({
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

          if (
            error instanceof TurnOwnershipError ||
            error instanceof RunOwnershipError ||
            error instanceof IdentityOwnerError
          ) {
            if (acceptsJson(req)) {
              sendJson(res, 403, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              403,
              renderAuthenticatedError({
                status: 403,
                title: "Forbidden",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (
            error instanceof Error &&
            "statusCode" in error &&
            (error as { statusCode?: unknown }).statusCode === 503
          ) {
            if (acceptsJson(req)) {
              sendJson(res, 503, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              503,
              renderAuthenticatedError({
                status: 503,
                title: "Service Unavailable",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (
            error instanceof InvalidAdmissionCapError ||
            error instanceof AdmissionLimitError
          ) {
            const status = error instanceof InvalidAdmissionCapError ? 400 : 409;
            if (acceptsJson(req)) {
              sendJson(res, status, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              status,
              renderAuthenticatedError({
                status,
                title: status === 400 ? "Bad Request" : "Conflict",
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
              renderAuthenticatedError({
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
              renderAuthenticatedError({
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
              renderAuthenticatedError({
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
              renderAuthenticatedError({
                status: 413,
                title: "Payload Too Large",
                message: error.message,
                nonce,
              }),
              nonce,
            );
            return;
          }

          if (
            error instanceof BadRequestError ||
            error instanceof InvalidSessionQueryError ||
            error instanceof InvalidPromptError
          ) {
            if (acceptsJson(req)) {
              sendJson(res, 400, { error: error.message });
              return;
            }
            const nonce = createNonce();
            sendHtml(
              res,
              400,
              renderAuthenticatedError({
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
            renderAuthenticatedError({
              status: 500,
              title: "Internal Server Error",
              message: "An unexpected error occurred while processing the request.",
              nonce,
            }),
            nonce,
          );
        });
      };

      const httpServer: Server | https.Server =
        tlsConfig !== undefined
          ? http2.createSecureServer({ cert: tlsConfig.cert, key: tlsConfig.key, allowHTTP1: true }, requestListener)
          : http.createServer(requestListener);
      httpServer.on("session", (session: ServerHttp2Session) => {
        http2Sessions.add(session);
        session.on("close", () => http2Sessions.delete(session));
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
        url: `${protocol}://${host}:${info.port}`,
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
      if ("closeAllConnections" in current) current.closeAllConnections();
      for (const session of http2Sessions) session.destroy();
      http2Sessions.clear();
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
