// C-10 Identity against the fake GitHub (C-11): owner-only admission by numeric ID (A-19),
// single-use state and PKCE sign-ins with fixed failure codes (A-23), sealed tokens (A-22),
// browser sessions that survive a restart, sign-out, and logs without secrets (A-05).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { PENDING_LIMIT, SECRET_KEY_FILE, SESSION_LIFETIME_MS, SIGNIN_LIFETIME_MS, openIdentity, openToken, sealToken } from "../../src/identity/identity.ts";
import type { Identity } from "../../src/identity/identity.ts";
import { IDENTITY_FILE, createFileStore } from "../../src/store/file-store.ts";
import type { AppStore } from "../../src/store/store.ts";
import type { FakeGitHub, FakeGitHubUser } from "../support/fake-github.ts";
import { testDataDir } from "../support/isolation.ts";
import { request } from "../support/server-fixture.ts";
import { CLIENT_ID, CLIENT_SECRET, OWNER, STRANGER, gitHubSettings, startGitHub } from "../support/sign-in.ts";
import { OWNER_ID } from "../support/store-records.ts";

const SERVER_PORT = 4199;
const REDIRECT = `http://127.0.0.1:${SERVER_PORT}/auth/github/callback`;

const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface Setup {
  identity: Identity;
  github: FakeGitHub;
  store: AppStore;
  dataDir: string;
  logs: string[];
  clock: { at: number };
  reopen(): Promise<Identity>;
}

async function setup(options: { timeoutMs?: number; store?: (store: AppStore) => AppStore; users?: FakeGitHubUser[] } = {}): Promise<Setup> {
  const data = await testDataDir();
  cleanups.push(() => data.remove());
  const github = await startGitHub(options.users);
  cleanups.push(() => github.close());
  github.redirectUri = REDIRECT;
  const logs: string[] = [];
  const clock = { at: Date.parse("2026-12-20T00:00:00Z") };
  const files = createFileStore(join(data.dir, "sessions"), { ownerId: OWNER_ID, now: () => clock.at, log: (line) => logs.push(line) });
  const store = options.store ? options.store(files) : files;
  const reopen = () =>
    openIdentity({
      dataDir: data.dir,
      store,
      github: gitHubSettings(github, "127.0.0.1", SERVER_PORT),
      ownerId: OWNER_ID,
      now: () => clock.at,
      log: (line) => logs.push(line),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
  return { identity: await reopen(), github, store, dataDir: data.dir, logs, clock, reopen };
}

/** Authorizes at the fake GitHub as its current approver; the callback query it redirects back with. */
async function authorize(github: FakeGitHub, authorizeUrl: string, deny = false): Promise<URLSearchParams> {
  const fields = Object.fromEntries(new URL(authorizeUrl).searchParams);
  if (deny) fields.deny = "1";
  const res = await request(github.port, { path: "/login/oauth/authorize", form: fields });
  assert.equal(res.status, 302, res.body);
  const back = new URL(String(res.headers.location));
  assert.equal(`${back.origin}${back.pathname}`, REDIRECT);
  return back.searchParams;
}

async function signIn(s: Setup) {
  const { authorizeUrl, signinCookie } = s.identity.begin();
  const result = await s.identity.finish(await authorize(s.github, authorizeUrl), signinCookie);
  assert.ok(typeof result === "object", `signed in: ${String(result)}`);
  return result;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

test("begin() sends the browser to GitHub's authorize page with this app, its callback, a fresh state and an S256 challenge, asking no scope", async () => {
  const s = await setup();
  const first = s.identity.begin();
  const second = s.identity.begin();
  const url = new URL(first.authorizeUrl);
  assert.equal(`${url.origin}${url.pathname}`, `${s.github.url}/login/oauth/authorize`);
  assert.deepEqual([...url.searchParams.keys()].sort(), ["allow_signup", "client_id", "code_challenge", "code_challenge_method", "redirect_uri", "state"]);
  assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(url.searchParams.get("redirect_uri"), REDIRECT);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("allow_signup"), "false");
  assert.match(url.searchParams.get("state") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.match(url.searchParams.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.match(first.signinCookie, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.signinCookie, second.signinCookie);
  assert.notEqual(url.searchParams.get("state"), new URL(second.authorizeUrl).searchParams.get("state"));
  assert.ok(!first.authorizeUrl.includes(first.signinCookie), "the cookie is not the state");
  assert.ok(!first.authorizeUrl.includes(CLIENT_SECRET));
});

test("the owner signs in: a browser session by hash and a sealed token are saved; the session and token survive a restart", async () => {
  const s = await setup();
  const result = await signIn(s);
  assert.deepEqual(result.user, { githubId: OWNER_ID, login: OWNER.login, avatarUrl: "" });
  assert.match(result.sessionCookie, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(s.identity.check(result.sessionCookie), result.user);
  const token = s.github.issuedTokens[0] ?? "";
  assert.ok(token.startsWith("gho_fake_"));
  assert.equal(s.identity.tokenFor(OWNER_ID), token);
  assert.equal(s.identity.tokenFor(STRANGER.id), undefined);

  const saved = await readFile(join(s.dataDir, IDENTITY_FILE), "utf8");
  assert.ok(!saved.includes(token) && !saved.includes(result.sessionCookie), "only ciphertext and hashes are saved (A-22)");
  assert.deepEqual(
    (await s.store.loadBrowserSessions()).map((e) => [e.hash, e.githubId, e.expiresAt]),
    [[sha256(result.sessionCookie), OWNER_ID, s.clock.at + SESSION_LIFETIME_MS]],
  );
  const [user] = await s.store.loadUsers();
  assert.match(user?.sealedToken ?? "", /^v1:/);
  const key = (await readFile(join(s.dataDir, SECRET_KEY_FILE), "utf8")).trim();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  if (process.platform !== "win32") assert.equal((await stat(join(s.dataDir, SECRET_KEY_FILE))).mode & 0o777, 0o600);

  const again = await s.reopen();
  assert.deepEqual(again.check(result.sessionCookie), result.user, "still signed in after a restart");
  assert.equal(again.tokenFor(OWNER_ID), token, "the token opens with the same key");
  assert.equal((await readFile(join(s.dataDir, SECRET_KEY_FILE), "utf8")).trim(), key, "the key is kept");
  s.clock.at += SESSION_LIFETIME_MS;
  assert.equal(again.check(result.sessionCookie), undefined, "expired after 30 days");
  for (const bad of [undefined, "", "x", "A".repeat(43), `${result.sessionCookie}x`]) assert.equal(again.check(bad), undefined, String(bad));
  assert.deepEqual(s.logs, []);
  assert.deepEqual(
    s.github.requests.map((r) => `${r.method} ${r.path}`),
    ["POST /login/oauth/authorize", "POST /login/oauth/access_token", "GET /user"],
    "no GitHub writes beyond the sign-in",
  );
});

test("someone other than the owner is not admitted, even with the owner's login: nothing is saved and their token is dropped (A-19, A-23)", async () => {
  const impostor = { id: 31337, login: OWNER.login, avatar_url: "" };
  const s = await setup({ users: [OWNER, impostor] });
  s.github.approver = impostor.id;
  const { authorizeUrl, signinCookie } = s.identity.begin();
  assert.equal(await s.identity.finish(await authorize(s.github, authorizeUrl), signinCookie), "not-admitted");
  assert.deepEqual(await s.store.loadUsers(), []);
  assert.deepEqual(await s.store.loadBrowserSessions(), []);
  assert.equal(s.identity.tokenFor(impostor.id), undefined);
  assert.deepEqual(s.logs, ["sign-in not admitted"]);
  assert.ok(!(await readFile(join(s.dataDir, IDENTITY_FILE), "utf8").catch(() => "")).includes(s.github.issuedTokens[0] ?? "-"));
});

test("each failed callback ends with one fixed code and no session: missing, foreign, replayed or expired sign-ins, denial, state and code problems", async () => {
  const s = await setup();
  const cases: Array<[string, () => Promise<string | object>]> = [];
  const fresh = async () => {
    const begun = s.identity.begin();
    return { ...begun, query: await authorize(s.github, begun.authorizeUrl) };
  };
  cases.push(["no-pending-sign-in", async () => s.identity.finish((await fresh()).query, undefined)]);
  cases.push(["no-pending-sign-in", async () => s.identity.finish((await fresh()).query, randomBytes(32).toString("base64url"))]);
  cases.push([
    "no-pending-sign-in",
    async () => {
      const f = await fresh();
      const q = new URLSearchParams(f.query);
      q.set("state", "changed");
      assert.equal(await s.identity.finish(q, f.signinCookie), "failed");
      return s.identity.finish(f.query, f.signinCookie); // single use, even after a failure
    },
  ]);
  cases.push([
    "state-mismatch",
    async () => {
      const f = await fresh();
      const other = await fresh();
      return s.identity.finish(other.query, f.signinCookie);
    },
  ]);
  cases.push([
    "denied",
    async () => {
      const begun = s.identity.begin();
      return s.identity.finish(await authorize(s.github, begun.authorizeUrl, true), begun.signinCookie);
    },
  ]);
  cases.push([
    "no-code",
    async () => {
      const f = await fresh();
      f.query.delete("code");
      return s.identity.finish(f.query, f.signinCookie);
    },
  ]);
  cases.push([
    "token-refused",
    async () => {
      const f = await fresh();
      f.query.set("code", "not-a-code-github-gave");
      return s.identity.finish(f.query, f.signinCookie);
    },
  ]);
  cases.push([
    "expired",
    async () => {
      const f = await fresh();
      s.clock.at += SIGNIN_LIFETIME_MS;
      try {
        return await s.identity.finish(f.query, f.signinCookie);
      } finally {
        s.clock.at -= SIGNIN_LIFETIME_MS;
      }
    },
  ]);
  for (const [code, run] of cases) {
    s.logs.length = 0;
    const result = await run();
    assert.equal(result, "failed", code);
    assert.equal(s.logs.at(-1), `sign-in failed: ${code}`, code);
  }
  // A successful sign-in cannot be replayed either.
  const f = await fresh();
  assert.ok(typeof (await s.identity.finish(f.query, f.signinCookie)) === "object");
  assert.equal(await s.identity.finish(f.query, f.signinCookie), "failed");
  assert.equal(s.logs.at(-1), "sign-in failed: no-pending-sign-in");
  assert.equal((await s.store.loadBrowserSessions()).length, 1);
  for (const line of s.logs) {
    for (const secret of [...s.github.issuedTokens, CLIENT_SECRET]) assert.ok(!line.includes(secret));
  }
});

test("GitHub failures end the sign-in with a code: a wrong client secret, a slow GitHub (10-second limit), an unreachable one", async () => {
  const slow = await setup({ timeoutMs: 200 });
  slow.github.delayMs = 1000;
  const begun = slow.identity.begin();
  assert.equal(await slow.identity.finish(await authorize(slow.github, begun.authorizeUrl), begun.signinCookie), "failed");
  assert.deepEqual(slow.logs, ["sign-in failed: timeout"]);

  const s = await setup();
  const wrong = await openIdentity({
    dataDir: s.dataDir,
    store: s.store,
    github: { ...gitHubSettings(s.github, "127.0.0.1", SERVER_PORT), clientSecret: "wrong" },
    ownerId: OWNER_ID,
    log: (line) => s.logs.push(line),
  });
  const w = wrong.begin();
  assert.equal(await wrong.finish(await authorize(s.github, w.authorizeUrl), w.signinCookie), "failed");
  assert.deepEqual(s.logs, ["sign-in failed: token-http-401"]);

  s.logs.length = 0;
  const gone = s.identity.begin();
  const query = await authorize(s.github, gone.authorizeUrl);
  await s.github.close();
  assert.equal(await s.identity.finish(query, gone.signinCookie), "failed");
  assert.deepEqual(s.logs, ["sign-in failed: unreachable"]);
  assert.deepEqual(await s.store.loadBrowserSessions(), []);
});

test("the fake GitHub refuses a wrong client or redirect URI, a failed PKCE check and a reused code (C-11)", async () => {
  const s = await setup();
  const url = new URL(s.identity.begin().authorizeUrl);
  const changes: Array<[string, string]> = [
    ["client_id", "someone-else"],
    ["redirect_uri", "http://127.0.0.1:4199/elsewhere"],
    ["code_challenge_method", "plain"],
  ];
  for (const [name, value] of changes) {
    const fields = Object.fromEntries(url.searchParams);
    fields[name] = value;
    assert.equal((await request(s.github.port, { path: `/login/oauth/authorize?${new URLSearchParams(fields).toString()}` })).status, 400, name);
    assert.equal((await request(s.github.port, { path: "/login/oauth/authorize", form: fields })).status, 400, name);
  }
  const code = (await authorize(s.github, url.toString())).get("code") ?? "";
  const exchange = (verifier: string, c = code) =>
    request(s.github.port, {
      path: "/login/oauth/access_token",
      form: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code: c, redirect_uri: REDIRECT, code_verifier: verifier },
    });
  assert.match((await exchange("a-wrong-verifier")).body, /bad_verification_code/);
  assert.match((await exchange("a-wrong-verifier")).body, /bad_verification_code/, "the code was used up");
});

test("sealed tokens open only with the same key and GitHub ID, and not after any change (A-22)", () => {
  const key = randomBytes(32);
  const sealed = sealToken(key, OWNER_ID, "gho_example");
  assert.match(sealed, /^v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]{22}$/);
  assert.notEqual(sealToken(key, OWNER_ID, "gho_example"), sealed, "a fresh IV each time");
  assert.equal(openToken(key, OWNER_ID, sealed), "gho_example");
  assert.equal(openToken(key, OWNER_ID + 1, sealed), undefined, "another user's ID");
  assert.equal(openToken(randomBytes(32), OWNER_ID, sealed), undefined, "another key");
  const [v, iv = "", ct = "", tag = ""] = sealed.split(":");
  const flip = (text: string) => (text[0] === "A" ? "B" : "A") + text.slice(1);
  for (const changed of [`${v}:${flip(iv)}:${ct}:${tag}`, `${v}:${iv}:${flip(ct)}:${tag}`, `${v}:${iv}:${ct}:${flip(tag)}`, `v2:${iv}:${ct}:${tag}`, "", "garbage"]) {
    assert.equal(openToken(key, OWNER_ID, changed), undefined, changed);
  }
});

test("sign-out needs this session's form token and ends only that browser session", async () => {
  const s = await setup();
  const a = await signIn(s);
  const b = await signIn(s);
  const formA = s.identity.formToken(a.sessionCookie);
  assert.match(formA, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(formA, s.identity.formToken(b.sessionCookie));
  assert.equal(await s.identity.signOut(a.sessionCookie, undefined), false);
  assert.equal(await s.identity.signOut(a.sessionCookie, s.identity.formToken(b.sessionCookie)), false);
  assert.equal(await s.identity.signOut(undefined, formA), false);
  assert.ok(s.identity.check(a.sessionCookie));
  assert.equal(await s.identity.signOut(a.sessionCookie, formA), true);
  assert.equal(s.identity.check(a.sessionCookie), undefined);
  assert.ok(s.identity.check(b.sessionCookie), "the other browser stays signed in");
  assert.deepEqual((await s.store.loadBrowserSessions()).map((e) => e.hash), [sha256(b.sessionCookie)]);
  assert.equal((await s.reopen()).check(a.sessionCookie), undefined, "and stays signed out after a restart");
  assert.equal(await s.identity.signOut(a.sessionCookie, formA), false, "once only");
});

test("a store that cannot save keeps the sign-in until restart and logs a code only; checks never touch the store (A-18)", async () => {
  let failing = false;
  const s = await setup({
    store: (files) => ({
      ...files,
      saveUser: (user) => (failing ? Promise.reject(Object.assign(new Error("disk said gho_secret"), { code: "EIO" })) : files.saveUser(user)),
      loadBrowserSessions: () => (failing ? Promise.reject(new Error("down")) : files.loadBrowserSessions()),
    }),
  });
  failing = true;
  const result = await signIn(s);
  assert.deepEqual(s.logs, ["sign-in save failed: EIO"]);
  assert.ok(s.identity.check(result.sessionCookie), "signed in for now");
  failing = false;
  assert.equal((await s.reopen()).check(result.sessionCookie), undefined, "not after a restart");
});

test("a damaged secret-key file stops Identity with one line naming the file, never the key", async () => {
  const s = await setup();
  const file = join(s.dataDir, SECRET_KEY_FILE);
  for (const damaged of ["", "short", `${"A".repeat(43)}!`]) {
    await writeFile(file, damaged);
    await assert.rejects(s.reopen(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, `archon-lite: the secret key file ${file} is damaged. Restore it; deleting it signs everyone out and loses the saved GitHub tokens.`);
      return true;
    });
  }
});

test(`pending sign-ins are capped at ${PENDING_LIMIT}: the oldest gives way`, async () => {
  const s = await setup();
  const oldest = s.identity.begin();
  const query = await authorize(s.github, oldest.authorizeUrl);
  for (let i = 0; i < PENDING_LIMIT; i++) s.identity.begin();
  assert.equal(await s.identity.finish(query, oldest.signinCookie), "failed");
  assert.deepEqual(s.logs, ["sign-in failed: no-pending-sign-in"]);
});
