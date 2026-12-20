// C-11 fake GitHub for tests (A-08, A-24): the OAuth authorize page and token endpoint and the
// API's GET /user, over plain HTTP. It refuses a wrong client, secret or redirect URI and a failed
// PKCE (S256) check, returns `state` unchanged, and records every request so tests can show that
// Archon-Lite makes no GitHub writes. Given `tokenFile` instead of `users` it is the OAuth
// stand-in (test/standin/oauth-standin.ts): no GET /user, and the token endpoint hands out the
// token in that file, read on each exchange and never logged. Node built-ins only; nothing in
// src/ imports it.
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface FakeGitHubUser {
  id: number;
  login: string;
  avatar_url?: string;
  /** The token the token endpoint hands out for this user, which GET /user then knows. Default: a new fake one per sign-in. */
  token?: string;
}

export interface FakeGitHubOptions {
  /** Default 127.0.0.1. */
  host?: string;
  port: number;
  clientId: string;
  clientSecret: string;
  /** The one callback URL it redirects to; may be changed later through the returned object. */
  redirectUri: string;
  /** The accounts it knows, served by GET /user. Exactly one of `users` and `tokenFile`. */
  users?: FakeGitHubUser[];
  /** Stand-in mode: the file holding the one real token to hand out (one line); no GET /user. */
  tokenFile?: string;
}

/** A token as GitHub would hand it out: one printable line. */
const TOKEN_TEXT = /^[\x21-\x7e]{1,4096}$/;

/** The token in a stand-in token file, or undefined when the file is missing or not one token line. Never logged. */
export async function readTokenFile(path: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  const token = text.replace(/\r?\n$/, "");
  return TOKEN_TEXT.test(token) ? token : undefined;
}

export interface FakeRequest {
  method: string;
  /** The path without the query. */
  path: string;
}

export interface FakeGitHub {
  url: string;
  port: number;
  redirectUri: string;
  /** Who approves the next authorization: a user's ID. Default: the first user's. */
  approver: number;
  /** Delay before the token endpoint and /user answer (tests of the 10-second limit). */
  delayMs: number;
  /** Every request so far. */
  readonly requests: FakeRequest[];
  /** Tokens handed out, so tests can look for them in logs, pages and records. */
  readonly issuedTokens: string[];
  close(): Promise<void>;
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

interface Grant {
  /** The approving account; undefined in stand-in mode, where the token file decides. */
  user: FakeGitHubUser | undefined;
  challenge: string;
  redirectUri: string;
}

/** Starts the fake GitHub (given `users`) or the OAuth stand-in (given `tokenFile`) on host:port. */
export async function startFakeGitHub(options: FakeGitHubOptions): Promise<FakeGitHub> {
  const host = options.host ?? "127.0.0.1";
  const { users, tokenFile } = options;
  if ((users === undefined) === (tokenFile === undefined)) throw new TypeError("give exactly one of users and tokenFile");
  const grants = new Map<string, Grant>();
  const tokens = new Map<string, FakeGitHubUser>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const fake: FakeGitHub = {
    url: `http://${host}:${options.port}`,
    port: options.port,
    redirectUri: options.redirectUri,
    approver: users?.[0]?.id ?? 0,
    delayMs: 0,
    requests: [],
    issuedTokens: [],
    close: async () => {},
  };

  /** The authorization request's problem, if it is not this app's. */
  function refusal(params: URLSearchParams): string | undefined {
    if (params.get("client_id") !== options.clientId) return "unknown client";
    if (params.get("redirect_uri") !== fake.redirectUri) return "redirect URI mismatch";
    if (params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) return "PKCE S256 required";
    return undefined;
  }

  function redirectBack(res: ServerResponse, params: Record<string, string>): void {
    const target = new URL(fake.redirectUri);
    for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
    reply(res, 302, "text/plain; charset=utf-8", "", { Location: target.toString() });
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", fake.url);
    fake.requests.push({ method, path: url.pathname });

    if (url.pathname === "/login/oauth/authorize" && method === "GET") {
      const problem = refusal(url.searchParams);
      if (problem) return reply(res, 400, "text/plain; charset=utf-8", `refused: ${problem}`);
      const fields = [...url.searchParams].map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`).join("");
      return reply(
        res,
        200,
        "text/html; charset=utf-8",
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake GitHub</title></head><body>` +
          `<h1>Authorize Archon-Lite</h1><form method="post" action="/login/oauth/authorize">${fields}` +
          `<button type="submit">Authorize (stand-in)</button> <button type="submit" name="deny" value="1">Cancel</button></form></body></html>`,
      );
    }
    if (url.pathname === "/login/oauth/authorize" && method === "POST") {
      const params = await body(req);
      const problem = refusal(params);
      if (problem) return reply(res, 400, "text/plain; charset=utf-8", `refused: ${problem}`);
      const state = params.get("state") ?? "";
      if (params.get("deny")) return redirectBack(res, { error: "access_denied", state });
      const user = users?.find((u) => u.id === fake.approver);
      if (users && !user) return reply(res, 400, "text/plain; charset=utf-8", "refused: no such user");
      const code = randomBytes(10).toString("hex");
      grants.set(code, { user, challenge: params.get("code_challenge") ?? "", redirectUri: fake.redirectUri });
      return redirectBack(res, { code, state });
    }
    if (url.pathname === "/login/oauth/access_token" && method === "POST") {
      const params = await body(req);
      await sleep(fake.delayMs);
      if (params.get("client_id") !== options.clientId || params.get("client_secret") !== options.clientSecret) {
        return json(res, 401, { error: "incorrect_client_credentials" });
      }
      const code = params.get("code") ?? "";
      const grant = grants.get(code);
      grants.delete(code); // single use
      if (!grant) return json(res, 200, { error: "bad_verification_code" });
      if (params.get("redirect_uri") !== grant.redirectUri) return json(res, 200, { error: "redirect_uri_mismatch" });
      const verifier = params.get("code_verifier") ?? "";
      if (createHash("sha256").update(verifier, "ascii").digest("base64url") !== grant.challenge) {
        return json(res, 200, { error: "bad_verification_code", error_description: "PKCE check failed" });
      }
      if (!grant.user) {
        // Stand-in mode: the real token in the file, read now so a refreshed file applies at once.
        const token = tokenFile === undefined ? undefined : await readTokenFile(tokenFile);
        if (token === undefined) return json(res, 503, { error: "temporarily_unavailable" });
        return json(res, 200, { access_token: token, token_type: "bearer", scope: "" });
      }
      const token = grant.user.token ?? `gho_fake_${randomBytes(12).toString("hex")}`;
      tokens.set(token, grant.user);
      fake.issuedTokens.push(token);
      return json(res, 200, { access_token: token, token_type: "bearer", scope: "" });
    }
    if (url.pathname === "/user" && method === "GET" && users) {
      await sleep(fake.delayMs);
      const auth = req.headers.authorization ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
      // A user's fixed token is known even if another server (the OAuth stand-in) handed it out.
      const user = bearer === undefined ? undefined : (tokens.get(bearer) ?? users.find((u) => u.token === bearer));
      if (!user) return json(res, 401, { message: "Bad credentials" });
      return json(res, 200, { id: user.id, login: user.login, avatar_url: user.avatar_url ?? "" });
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
