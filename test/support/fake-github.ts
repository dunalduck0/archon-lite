// C-11 fake GitHub for tests (A-08, A-24): the OAuth device flow (POST /login/device/code, a
// device page where a test approves or cancels a code, and the device-code grant on
// /login/oauth/access_token) and the API's GET /user, over plain HTTP. It refuses a wrong client
// or grant type and unknown or used device codes, can script `authorization_pending`,
// `slow_down`, `expired_token` and `access_denied` answers and a token with or without
// `expires_in`, grants the scopes asked for (or scripted ones), reported as the token answer's
// `scope` and GET /user's `X-OAuth-Scopes` header, either of which can be left out, and records every request so tests can show that Archon-Lite makes no GitHub
// writes and polls no faster than asked. Node built-ins only; nothing in src/ imports it.
import { randomBytes, randomInt } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

export interface FakeGitHubUser {
  id: number;
  login: string;
  avatar_url?: string;
  /** The token handed out for this user, which GET /user then knows. Default: a new fake one per sign-in. */
  token?: string;
}

export interface FakeGitHubOptions {
  /** Default 127.0.0.1. */
  host?: string;
  port: number;
  clientId: string;
  /** The accounts it knows, served by GET /user. */
  users: FakeGitHubUser[];
}

export interface FakeRequest {
  method: string;
  /** The path without the query. */
  path: string;
  /** When it arrived (Date.now()). */
  at: number;
  /** The form fields of a POST to the OAuth endpoints (device codes included: the fake is test-only). */
  fields?: Record<string, string>;
}

export interface FakeGitHub {
  url: string;
  port: number;
  /** Who approves codes on the device page: a user's ID. Default: the first user's. */
  approver: number;
  /** Device-code answers' `interval` (seconds; undefined leaves it out). Default 1. */
  interval: number | undefined;
  /** Device-code answers' `expires_in` (seconds). Default 900. */
  expiresIn: number;
  /** Fields merged into the next device-code answer only (unsafe-answer tests); undefined values remove a field. */
  nextDeviceAnswer: Record<string, unknown> | undefined;
  /** Errors the token endpoint answers next, in order, before anything else (e.g. `slow_down`). */
  readonly script: string[];
  /** `expires_in` (seconds) on tokens handed out; undefined leaves it out. */
  tokenExpiresIn: number | undefined;
  /** The scopes tokens handed out from now on are granted (GitHub's `repo,read:org` form). Default undefined: the ones asked for. */
  grantScopes: string | undefined;
  /** Token answers carry `scope`. Default true. */
  tokenScope: boolean;
  /** GET /user answers carry `X-OAuth-Scopes` (GitHub leaves it off for tokens without OAuth scopes). Default true. */
  scopesHeader: boolean;
  /** Delay before the device-code, token and /user endpoints answer (tests of the 10-second limit). */
  delayMs: number;
  /** Every request so far. */
  readonly requests: FakeRequest[];
  /** Tokens handed out, so tests can look for them in logs, pages and records. */
  readonly issuedTokens: string[];
  /** Device codes handed out, likewise. */
  readonly deviceCodes: string[];
  /** Approves (or with `deny` cancels) a user code as `as` (default `approver`); false for an unknown or settled code. */
  approve(userCode: string, options?: { deny?: boolean; as?: number }): boolean;
  close(): Promise<void>;
}

interface DeviceGrant {
  deviceCode: string;
  userCode: string;
  /** The `scope` the device-code request asked for. */
  scope: string;
  expiresAt: number;
  /** The approving account once approved; "denied" once cancelled. */
  decision: FakeGitHubUser | "denied" | undefined;
  /** A token was handed out: the code is used up. */
  used: boolean;
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  const text = Buffer.concat(chunks).toString("utf8");
  if ((req.headers["content-type"] ?? "").startsWith("application/json")) {
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === "object" && value !== null) {
        return new URLSearchParams(Object.entries(value).map(([k, v]) => [k, String(v)]));
      }
    } catch {
      // fall through: no fields
    }
    return new URLSearchParams();
  }
  return new URLSearchParams(text);
}

function reply(res: ServerResponse, status: number, type: string, text: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": type, "Content-Length": String(Buffer.byteLength(text)), ...headers });
  res.end(text);
}

const json = (res: ServerResponse, status: number, value: unknown) => reply(res, status, "application/json; charset=utf-8", JSON.stringify(value));
const page = (res: ServerResponse, status: number, main: string) =>
  reply(res, status, "text/html; charset=utf-8", `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake GitHub</title></head><body>${main}</body></html>`);

const CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ0123456789";
const userCodeOf = () => {
  const pick = () => CODE_LETTERS[randomInt(CODE_LETTERS.length)];
  return `${Array.from({ length: 4 }, pick).join("")}-${Array.from({ length: 4 }, pick).join("")}`;
};

/** Starts the fake GitHub on host:port. */
export async function startFakeGitHub(options: FakeGitHubOptions): Promise<FakeGitHub> {
  const host = options.host ?? "127.0.0.1";
  const { users } = options;
  const grants = new Map<string, DeviceGrant>();
  /** Tokens handed out: whose, and their granted scopes in GitHub's comma form. */
  const tokens = new Map<string, { user: FakeGitHubUser; scopes: string }>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const fake: FakeGitHub = {
    url: `http://${host}:${options.port}`,
    port: options.port,
    approver: users[0]?.id ?? 0,
    interval: 1,
    expiresIn: 900,
    nextDeviceAnswer: undefined,
    script: [],
    tokenExpiresIn: undefined,
    grantScopes: undefined,
    tokenScope: true,
    scopesHeader: true,
    delayMs: 0,
    requests: [],
    issuedTokens: [],
    deviceCodes: [],
    approve(userCode, how = {}) {
      const grant = [...grants.values()].find((g) => g.userCode === userCode.trim().toUpperCase());
      if (!grant || grant.decision !== undefined || grant.expiresAt <= Date.now()) return false;
      if (how.deny) {
        grant.decision = "denied";
        return true;
      }
      const user = users.find((u) => u.id === (how.as ?? fake.approver));
      if (!user) return false;
      grant.decision = user;
      return true;
    },
    close: async () => {},
  };

  function deviceCode(res: ServerResponse, params: URLSearchParams): void {
    if (params.get("client_id") !== options.clientId) return json(res, 401, { error: "incorrect_client_credentials" });
    const grant: DeviceGrant = {
      deviceCode: randomBytes(20).toString("hex"),
      userCode: userCodeOf(),
      scope: params.get("scope") ?? "",
      expiresAt: Date.now() + fake.expiresIn * 1000,
      decision: undefined,
      used: false,
    };
    grants.set(grant.deviceCode, grant);
    fake.deviceCodes.push(grant.deviceCode);
    const answer: Record<string, unknown> = {
      device_code: grant.deviceCode,
      user_code: grant.userCode,
      verification_uri: `${fake.url}/login/device`,
      expires_in: fake.expiresIn,
      ...(fake.interval === undefined ? {} : { interval: fake.interval }),
      ...fake.nextDeviceAnswer,
    };
    fake.nextDeviceAnswer = undefined;
    for (const [key, value] of Object.entries(answer)) if (value === undefined) delete answer[key];
    json(res, 200, answer);
  }

  function token(res: ServerResponse, params: URLSearchParams): void {
    if (params.get("client_id") !== options.clientId) return json(res, 200, { error: "incorrect_client_credentials" });
    if (params.get("grant_type") !== DEVICE_GRANT_TYPE) return json(res, 200, { error: "unsupported_grant_type" });
    const grant = grants.get(params.get("device_code") ?? "");
    if (!grant || grant.used) return json(res, 200, { error: "incorrect_device_code" });
    const scripted = fake.script.shift();
    if (scripted !== undefined) {
      if (scripted === "slow_down") return json(res, 200, { error: scripted, interval: (fake.interval ?? 5) + 5 });
      return json(res, 200, { error: scripted });
    }
    if (grant.expiresAt <= Date.now()) return json(res, 200, { error: "expired_token" });
    if (grant.decision === undefined) return json(res, 200, { error: "authorization_pending" });
    if (grant.decision === "denied") return json(res, 200, { error: "access_denied" });
    grant.used = true;
    const value = grant.decision.token ?? `gho_fake_${randomBytes(12).toString("hex")}`;
    const scopes = fake.grantScopes ?? grant.scope.split(" ").filter((s) => s !== "").join(",");
    tokens.set(value, { user: grant.decision, scopes });
    fake.issuedTokens.push(value);
    json(res, 200, {
      access_token: value,
      token_type: "bearer",
      ...(fake.tokenScope ? { scope: scopes } : {}),
      ...(fake.tokenExpiresIn === undefined ? {} : { expires_in: fake.tokenExpiresIn }),
    });
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", fake.url);
    const record: FakeRequest = { method, path: url.pathname, at: Date.now() };
    fake.requests.push(record);

    if (url.pathname === "/login/device/code" && method === "POST") {
      const params = await body(req);
      record.fields = Object.fromEntries(params);
      await sleep(fake.delayMs);
      return deviceCode(res, params);
    }
    if (url.pathname === "/login/oauth/access_token" && method === "POST") {
      const params = await body(req);
      record.fields = Object.fromEntries(params);
      await sleep(fake.delayMs);
      return token(res, params);
    }
    if (url.pathname === "/login/device" && method === "GET") {
      return page(
        res,
        200,
        `<h1>Device activation</h1><form method="post" action="/login/device">` +
          `<label for="user_code">Code</label> <input id="user_code" name="user_code" autocomplete="off">` +
          ` <button type="submit" name="decision" value="authorize">Authorize (fake)</button>` +
          ` <button type="submit" name="decision" value="deny">Cancel</button></form>`,
      );
    }
    if (url.pathname === "/login/device" && method === "POST") {
      const params = await body(req);
      const code = params.get("user_code") ?? "";
      const done = fake.approve(code, { deny: params.get("decision") === "deny" });
      return page(res, done ? 200 : 400, done ? `<h1>Done</h1><p>${escape(code)} is ${params.get("decision") === "deny" ? "cancelled" : "authorized"}.</p>` : `<h1>Unknown code</h1>`);
    }
    if (url.pathname === "/user" && method === "GET") {
      await sleep(fake.delayMs);
      const auth = req.headers.authorization ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
      const known = bearer === undefined ? undefined : tokens.get(bearer);
      if (!known) return json(res, 401, { message: "Bad credentials" });
      const { user, scopes } = known;
      const profile = JSON.stringify({ id: user.id, login: user.login, avatar_url: user.avatar_url ?? "" });
      return reply(res, 200, "application/json; charset=utf-8", profile, fake.scopesHeader ? { "X-OAuth-Scopes": scopes.split(",").join(", ") } : {});
    }
    reply(res, 404, "text/plain; charset=utf-8", "not found");
  }

  const server = createServer((req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, "text/plain; charset=utf-8", "error");
      else res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port: options.port, host, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return fake;
}
