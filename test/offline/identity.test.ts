// C-10 Identity against the fake GitHub (C-11): the device flow with checked device-code answers,
// one poller per sign-in at GitHub's interval (A-23), owner-only admission by numeric ID (A-19),
// single-use results with fixed failure codes, sealed v2 grants with their expiry (A-22, A-29),
// browser sessions that survive a restart, sign-out, and logs without secrets (A-05); from T-06
// the scopes GitHub reports for the token, sealed with the grant and named in one log line.
import assert from "node:assert/strict";
import { createHash, hkdfSync, randomBytes } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  PENDING_LIMIT,
  SCOPES,
  SECRET_KEY_FILE,
  SESSION_LIFETIME_MS,
  SIGNIN_LIFETIME_MS,
  SLOW_DOWN_MS,
  openGrant,
  openIdentity,
  scopesLine,
  scopesOf,
  sealGrant,
} from "../../src/identity/identity.ts";
import type { Begun, Identity, Polled } from "../../src/identity/identity.ts";
import { IDENTITY_FILE, createFileStore } from "../../src/store/file-store.ts";
import type { AppStore } from "../../src/store/store.ts";
import { DEVICE_GRANT_TYPE } from "../support/fake-github.ts";
import type { FakeGitHub, FakeGitHubUser } from "../support/fake-github.ts";
import { testDataDir } from "../support/isolation.ts";
import { CLIENT_ID, OWNER, SCOPES_LINE, STRANGER, gitHubSettings, startGitHub } from "../support/sign-in.ts";
import { OWNER_ID } from "../support/store-records.ts";

const cleanups: Array<() => Promise<void> | void> = [];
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
  /** Every wait the pollers asked for, in ms (they actually wait 5 ms). */
  waits: number[];
  reopen(): Promise<Identity>;
}

interface SetupOptions {
  timeoutMs?: number;
  store?: (store: AppStore) => AppStore;
  users?: FakeGitHubUser[];
  clientId?: string;
}

async function setup(options: SetupOptions = {}): Promise<Setup> {
  const data = await testDataDir();
  cleanups.push(() => data.remove());
  const github = await startGitHub(options.users);
  cleanups.push(() => github.close());
  const logs: string[] = [];
  const waits: number[] = [];
  const clock = { at: Date.parse("2026-12-20T00:00:00Z") };
  const files = createFileStore(join(data.dir, "sessions"), { ownerId: OWNER_ID, now: () => clock.at, log: (line) => logs.push(line) });
  const store = options.store ? options.store(files) : files;
  const reopen = async () => {
    const identity = await openIdentity({
      dataDir: data.dir,
      store,
      github: { ...gitHubSettings(github), ...(options.clientId ? { clientId: options.clientId } : {}) },
      ownerId: OWNER_ID,
      now: () => clock.at,
      log: (line) => logs.push(line),
      schedule: (ms) => {
        waits.push(ms);
        return 5;
      },
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
    cleanups.push(() => identity.close());
    return identity;
  };
  return { identity: await reopen(), github, store, dataDir: data.dir, logs, clock, waits, reopen };
}

async function begun(s: Setup, identity = s.identity): Promise<Begun> {
  const result = await identity.begin();
  assert.ok(typeof result === "object", `begun: ${String(result)}`);
  return result;
}

/** Waits (bounded) until the sign-in is no longer pending. */
async function settled(identity: Identity, cookie: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (identity.peek(cookie) === "pending") {
    if (Date.now() > deadline) throw new Error("still pending");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const tokenRequests = (github: FakeGitHub) => github.requests.filter((r) => r.path === "/login/oauth/access_token");

/** Begins, approves at the fake GitHub (or cancels), waits for the poller and collects the result. */
async function signIn(s: Setup, options: { deny?: boolean; as?: number } = {}, identity = s.identity): Promise<Polled> {
  const b = await begun(s, identity);
  assert.ok(s.github.approve(b.userCode, options));
  await settled(identity, b.signinCookie);
  return identity.poll(b.signinCookie);
}

async function signedIn(s: Setup, identity = s.identity) {
  const result = await signIn(s, {}, identity);
  assert.equal(result.status, "signed-in");
  if (result.status !== "signed-in") throw new Error("unreachable");
  return result;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("begin() asks GitHub for a device code for this app with the repo and read:org scopes, and hands out a fresh sign-in cookie with the code", async () => {
  const s = await setup();
  const first = await begun(s);
  const second = await begun(s);
  const asks = s.github.requests.filter((r) => r.path === "/login/device/code");
  assert.equal(asks.length, 2);
  assert.deepEqual(asks[0]?.fields, { client_id: CLIENT_ID, scope: SCOPES });
  assert.equal(SCOPES, "repo read:org");
  assert.match(first.signinCookie, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.signinCookie, second.signinCookie);
  assert.notEqual(first.userCode, second.userCode);
  assert.match(first.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(first.verificationUri, `${s.github.url}/login/device`);
  assert.equal(first.expiresInMs, 900_000);
  for (const code of s.github.deviceCodes) assert.ok(!JSON.stringify(first).includes(code), "the device code stays inside Identity");
  assert.deepEqual(s.identity.poll(first.signinCookie) instanceof Promise, true);
  assert.equal((await s.identity.poll(first.signinCookie)).status, "pending");
  assert.equal(s.identity.peek(first.signinCookie), "pending");
});

test("unsafe device-code answers start nothing: a foreign or credentialed link, an odd code, a bad lifetime or interval (C-10)", async () => {
  const s = await setup();
  const port = s.github.port;
  const unsafe: Array<Record<string, unknown>> = [
    { verification_uri: "https://evil.example/login/device" },
    { verification_uri: `http://user:pass@127.0.0.1:${port}/login/device` },
    { verification_uri: "javascript:alert(1)" },
    { verification_uri: undefined },
    { user_code: "<b>CODE</b>" },
    { user_code: "abcd-1234" },
    { user_code: "AB" },
    { device_code: "line\nbreak" },
    { device_code: "x".repeat(1025) },
    { device_code: undefined },
    { expires_in: 0 },
    { expires_in: "900" },
    { expires_in: 1.5 },
    { interval: 0 },
    { interval: 61 },
    { interval: 2.5 },
  ];
  for (const answer of unsafe) {
    s.logs.length = 0;
    s.github.nextDeviceAnswer = answer;
    assert.equal(await s.identity.begin(), "failed", JSON.stringify(answer));
    assert.deepEqual(s.logs, ["sign-in failed: device-code-unsafe"], JSON.stringify(answer));
  }
  assert.equal(tokenRequests(s.github).length, 0, "no poller started");
  // A long lifetime is capped at 15 minutes; a missing interval means GitHub's default of 5 seconds.
  s.github.nextDeviceAnswer = { expires_in: 3600, interval: undefined };
  const capped = await begun(s);
  assert.equal(capped.expiresInMs, SIGNIN_LIFETIME_MS);
  assert.deepEqual(s.waits, [5000]);
});

test("a wrong client ID, a slow GitHub (10-second limit) and an unreachable one fail begin() with one code", async () => {
  const wrong = await setup({ clientId: "someone-else" });
  assert.equal(await wrong.identity.begin(), "failed");
  assert.deepEqual(wrong.logs, ["sign-in failed: device-code-http-401"]);

  const slow = await setup({ timeoutMs: 200 });
  slow.github.delayMs = 1000;
  assert.equal(await slow.identity.begin(), "failed");
  assert.deepEqual(slow.logs, ["sign-in failed: timeout"]);

  const gone = await setup();
  await gone.github.close();
  assert.equal(await gone.identity.begin(), "failed");
  assert.deepEqual(gone.logs, ["sign-in failed: unreachable"]);
});

test("the owner signs in: a browser session by hash and a sealed v2 grant are saved; the session and token survive a restart", async () => {
  const s = await setup();
  const result = await signedIn(s);
  assert.deepEqual(result.user, { githubId: OWNER_ID, login: OWNER.login, avatarUrl: "" });
  assert.match(result.sessionCookie, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(s.identity.check(result.sessionCookie), result.user);
  const token = s.github.issuedTokens[0] ?? "";
  assert.ok(token.startsWith("gho_fake_"));
  assert.equal(s.identity.tokenFor(OWNER_ID), token, "a grant without expires_in never expires");
  assert.equal(s.identity.tokenFor(STRANGER.id), undefined);
  assert.deepEqual(s.identity.profileFor(OWNER_ID), { login: OWNER.login }, "the commit login (C-10)");
  assert.equal(s.identity.profileFor(STRANGER.id), undefined);

  const saved = await readFile(join(s.dataDir, IDENTITY_FILE), "utf8");
  assert.ok(!saved.includes(token) && !saved.includes(result.sessionCookie), "only ciphertext and hashes are saved (A-22)");
  assert.deepEqual(
    (await s.store.loadBrowserSessions()).map((e) => [e.hash, e.githubId, e.expiresAt]),
    [[sha256(result.sessionCookie), OWNER_ID, s.clock.at + SESSION_LIFETIME_MS]],
  );
  const [user] = await s.store.loadUsers();
  assert.match(user?.sealedToken ?? "", /^v2:/);
  const key = (await readFile(join(s.dataDir, SECRET_KEY_FILE), "utf8")).trim();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  if (process.platform !== "win32") assert.equal((await stat(join(s.dataDir, SECRET_KEY_FILE))).mode & 0o777, 0o600);

  const again = await s.reopen();
  assert.deepEqual(again.check(result.sessionCookie), result.user, "still signed in after a restart");
  assert.equal(again.tokenFor(OWNER_ID), token, "the grant opens with the same key");
  assert.deepEqual(again.profileFor(OWNER_ID), { login: OWNER.login }, "the login is kept");
  assert.equal((await readFile(join(s.dataDir, SECRET_KEY_FILE), "utf8")).trim(), key, "the key is kept");
  s.clock.at += SESSION_LIFETIME_MS;
  assert.equal(again.check(result.sessionCookie), undefined, "expired after 30 days");
  for (const bad of [undefined, "", "x", "A".repeat(43), `${result.sessionCookie}x`]) assert.equal(again.check(bad), undefined, String(bad));
  assert.deepEqual(s.logs, [SCOPES_LINE], "one scopes line at sign-in, none at a restart");
  assert.deepEqual(
    [...new Set(s.github.requests.map((r) => `${r.method} ${r.path}`))],
    ["POST /login/device/code", "POST /login/oauth/access_token", "GET /user"],
    "no GitHub writes beyond the sign-in",
  );
  assert.deepEqual(tokenRequests(s.github)[0]?.fields, { client_id: CLIENT_ID, device_code: s.github.deviceCodes[0] ?? "", grant_type: DEVICE_GRANT_TYPE });
});

test("a grant with expires_in turns 'expired' at its time; neither the token nor the expiry is readable in the store; a new sign-in replaces it (A-29)", async () => {
  const s = await setup();
  s.github.tokenExpiresIn = 8 * 60 * 60;
  await signedIn(s);
  const first = s.github.issuedTokens[0] ?? "";
  assert.equal(s.identity.tokenFor(OWNER_ID), first);
  const expiresAt = s.clock.at + 8 * 60 * 60 * 1000;
  const saved = await readFile(join(s.dataDir, IDENTITY_FILE), "utf8");
  for (const shown of [first, String(expiresAt), new Date(expiresAt).toISOString(), String(8 * 60 * 60)]) assert.ok(!saved.includes(shown), shown);
  s.clock.at = expiresAt - 1;
  assert.equal(s.identity.tokenFor(OWNER_ID), first);
  s.clock.at = expiresAt;
  assert.equal(s.identity.tokenFor(OWNER_ID), "expired");
  assert.equal((await s.reopen()).tokenFor(OWNER_ID), "expired", "the expiry is sealed with the token");

  s.github.tokenExpiresIn = undefined;
  await signedIn(s);
  const second = s.github.issuedTokens[1] ?? "";
  assert.notEqual(second, first);
  assert.equal(s.identity.tokenFor(OWNER_ID), second, "re-sign-in replaces the grant");
  assert.equal((await s.reopen()).tokenFor(OWNER_ID), second);
});

test("someone other than the owner is not admitted, even with the owner's login: nothing is saved and their token is dropped (A-19, A-23)", async () => {
  const impostor = { id: 31337, login: OWNER.login, avatar_url: "" };
  const s = await setup({ users: [OWNER, impostor] });
  const b = await begun(s);
  assert.ok(s.github.approve(b.userCode, { as: impostor.id }));
  await settled(s.identity, b.signinCookie);
  assert.equal(s.identity.peek(b.signinCookie), "failed");
  assert.deepEqual(await s.identity.poll(b.signinCookie), { status: "not-admitted" });
  assert.deepEqual(await s.store.loadUsers(), []);
  assert.deepEqual(await s.store.loadBrowserSessions(), []);
  assert.equal(s.identity.tokenFor(impostor.id), undefined);
  assert.equal(s.identity.profileFor(impostor.id), undefined);
  assert.deepEqual(s.logs, ["sign-in not admitted"]);
  assert.ok(!(await readFile(join(s.dataDir, IDENTITY_FILE), "utf8").catch(() => "")).includes(s.github.issuedTokens[0] ?? "-"));
});

test("one poller per sign-in waits GitHub's interval, adds 5 seconds on slow_down, keeps going while pending or GitHub is slow, and stops on its result", async () => {
  const s = await setup({ timeoutMs: 100 });
  s.github.interval = 3;
  s.github.script.push("authorization_pending", "slow_down", "authorization_pending", "slow_down");
  const b = await begun(s);
  const deadline = Date.now() + 5000;
  while (tokenRequests(s.github).length < 4 && Date.now() < deadline) await pause(5);
  // A slow GitHub (past the time limit) is asked again at the next interval.
  s.github.delayMs = 300;
  await pause(250);
  s.github.delayMs = 0;
  await pause(350); // let the fake finish the answers nobody waits for any more
  assert.equal(s.identity.peek(b.signinCookie), "pending");
  assert.ok(s.github.approve(b.userCode));
  await settled(s.identity, b.signinCookie);
  assert.equal(s.identity.peek(b.signinCookie), "ready", s.logs.join(" | "));
  const asked = tokenRequests(s.github).length;
  assert.deepEqual(s.waits.slice(0, 5), [3000, 3000, 3000 + SLOW_DOWN_MS, 3000 + SLOW_DOWN_MS, 3000 + 2 * SLOW_DOWN_MS]);
  assert.ok(s.waits.slice(4).every((ms) => ms === 3000 + 2 * SLOW_DOWN_MS));
  assert.ok(s.logs.every((line) => !line.startsWith("sign-in failed")), s.logs.join("\n"));
  // Never two requests of one sign-in at a time: each ask starts after the previous answer.
  const times = tokenRequests(s.github).map((r) => r.at);
  assert.deepEqual(times, [...times].sort((a, b2) => a - b2));
  await pause(60);
  assert.equal(tokenRequests(s.github).length, asked, "no polling after the result");
  assert.equal((await s.identity.poll(b.signinCookie)).status, "signed-in");
});

test("GitHub's answers end a sign-in with one fixed code: denial, an expired code, anything else; the clock ends it too", async () => {
  const s = await setup();
  const cases: Array<[string, Polled["status"], () => Promise<Begun>]> = [
    [
      "denied",
      "denied",
      async () => {
        const b = await begun(s);
        assert.ok(s.github.approve(b.userCode, { deny: true }));
        return b;
      },
    ],
    [
      "expired",
      "expired",
      async () => {
        s.github.script.push("expired_token");
        return begun(s);
      },
    ],
    [
      "token-unsupported_grant_type",
      "failed",
      async () => {
        s.github.script.push("unsupported_grant_type");
        return begun(s);
      },
    ],
    [
      "token-error",
      "failed",
      async () => {
        s.github.script.push("Weird Error <x>");
        return begun(s);
      },
    ],
  ];
  for (const [code, status, start] of cases) {
    s.logs.length = 0;
    const b = await start();
    await settled(s.identity, b.signinCookie);
    assert.deepEqual(await s.identity.poll(b.signinCookie), { status }, code);
    assert.deepEqual(s.logs, [`sign-in failed: ${code}`], code);
  }
  // Past the code's lifetime the sign-in is expired, even if GitHub never says so.
  s.logs.length = 0;
  const late = await begun(s);
  s.clock.at += SIGNIN_LIFETIME_MS;
  assert.equal(s.identity.peek(late.signinCookie), "failed");
  assert.deepEqual(await s.identity.poll(late.signinCookie), { status: "expired" });
  assert.deepEqual(s.logs, ["sign-in failed: expired"]);
  assert.deepEqual(await s.store.loadBrowserSessions(), []);
});

test("results go only to the sign-in cookie that began them, once: missing, foreign and replayed cookies fail", async () => {
  const s = await setup();
  const b = await begun(s);
  assert.ok(s.github.approve(b.userCode));
  await settled(s.identity, b.signinCookie);
  for (const foreign of [undefined, "", "x", randomBytes(32).toString("base64url")]) {
    s.logs.length = 0;
    assert.equal(s.identity.peek(foreign), "failed");
    assert.deepEqual(await s.identity.poll(foreign), { status: "failed" }, String(foreign));
    assert.deepEqual(s.logs, ["sign-in failed: no-pending-sign-in"]);
  }
  assert.equal((await s.identity.poll(b.signinCookie)).status, "signed-in");
  s.logs.length = 0;
  assert.deepEqual(await s.identity.poll(b.signinCookie), { status: "failed" }, "a result is handed out once");
  assert.deepEqual(s.logs, ["sign-in failed: no-pending-sign-in"]);
  assert.equal((await s.store.loadBrowserSessions()).length, 1);
  for (const line of s.logs) for (const secret of [...s.github.issuedTokens, ...s.github.deviceCodes]) assert.ok(!line.includes(secret));
});

test(`pending sign-ins are capped at ${PENDING_LIMIT}: the next is busy until one ends`, async () => {
  const s = await setup();
  const started: Begun[] = [];
  for (let i = 0; i < PENDING_LIMIT; i++) started.push(await begun(s));
  assert.equal(await s.identity.begin(), "busy");
  assert.equal(s.github.requests.filter((r) => r.path === "/login/device/code").length, PENDING_LIMIT, "busy asks GitHub nothing");
  const first = started[0];
  assert.ok(first && s.github.approve(first.userCode, { deny: true }));
  await settled(s.identity, first.signinCookie);
  assert.ok(typeof (await s.identity.begin()) === "object", "a finished sign-in frees its place");
  assert.equal(await s.identity.begin(), "busy");
  s.clock.at += SIGNIN_LIFETIME_MS;
  assert.ok(typeof (await s.identity.begin()) === "object", "expired sign-ins free theirs");
});

test("close() stops every poller and refuses new sign-ins", async () => {
  const s = await setup();
  const b = await begun(s);
  const deadline = Date.now() + 5000;
  while (tokenRequests(s.github).length < 2 && Date.now() < deadline) await pause(5);
  s.identity.close();
  const asked = tokenRequests(s.github).length;
  assert.ok(s.github.approve(b.userCode));
  await pause(80);
  assert.equal(tokenRequests(s.github).length, asked, "no polling after close");
  assert.equal(await s.identity.begin(), "failed");
  assert.equal(s.identity.peek(b.signinCookie), "failed");
  assert.deepEqual(s.logs, []);
});

test("sealed grants open only with the same key and GitHub ID, and not after any change; v1 tokens are refused (A-22)", () => {
  const key = randomBytes(32);
  const grant = { token: "gho_example", expiresAt: 1_800_000_000_000 };
  const sealed = sealGrant(key, OWNER_ID, grant);
  assert.match(sealed, /^v2:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]{22}$/);
  assert.ok(!sealed.includes("gho_example") && !sealed.includes(String(grant.expiresAt)));
  assert.notEqual(sealGrant(key, OWNER_ID, grant), sealed, "a fresh IV each time");
  assert.deepEqual(openGrant(key, OWNER_ID, sealed), grant);
  assert.deepEqual(openGrant(key, OWNER_ID, sealGrant(key, OWNER_ID, { token: "gho_x", expiresAt: null })), { token: "gho_x", expiresAt: null });
  assert.equal(openGrant(key, OWNER_ID + 1, sealed), undefined, "another user's ID");
  assert.equal(openGrant(randomBytes(32), OWNER_ID, sealed), undefined, "another key");
  const [v, iv = "", ct = "", tag = ""] = sealed.split(":");
  const flip = (text: string) => (text[0] === "A" ? "B" : "A") + text.slice(1);
  for (const changed of [`${v}:${flip(iv)}:${ct}:${tag}`, `${v}:${iv}:${flip(ct)}:${tag}`, `${v}:${iv}:${ct}:${flip(tag)}`, `v1:${iv}:${ct}:${tag}`, `v3:${iv}:${ct}:${tag}`, "", "garbage"]) {
    assert.equal(openGrant(key, OWNER_ID, changed), undefined, changed);
  }
});

test("a stored v1 token (from before the device flow) opens as no grant: the owner must sign in again", async () => {
  const s = await setup();
  await signedIn(s);
  const [user] = await s.store.loadUsers();
  assert.ok(user);
  const [, iv, ct, tag] = user.sealedToken.split(":");
  await s.store.saveUser({ ...user, sealedToken: `v1:${iv}:${ct}:${tag}` });
  const again = await s.reopen();
  assert.equal(again.tokenFor(OWNER_ID), undefined);
});

test("sign-out needs this session's form token and ends only that browser session", async () => {
  const s = await setup();
  const a = await signedIn(s);
  const b = await signedIn(s);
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
      addBrowserSession: (entry) => (failing ? Promise.reject(Object.assign(new Error("disk said gho_secret"), { code: "EIO" })) : files.addBrowserSession(entry)),
      loadBrowserSessions: () => (failing ? Promise.reject(new Error("down")) : files.loadBrowserSessions()),
    }),
  });
  failing = true;
  const result = await signedIn(s);
  assert.deepEqual(s.logs, [SCOPES_LINE, "sign-in save failed: EIO", "sign-in save failed: EIO"]);
  assert.ok(s.identity.check(result.sessionCookie), "signed in for now");
  assert.ok(typeof s.identity.tokenFor(OWNER_ID) === "string");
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

/** The grant-sealing key Identity derives from `<dataDir>/secret-key` (as identity.ts does). */
async function sealKeyOf(dataDir: string): Promise<Buffer> {
  const secret = Buffer.from((await readFile(join(dataDir, SECRET_KEY_FILE), "utf8")).trim(), "base64url");
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "archon-lite token sealing v1", 32));
}

/** The owner's stored grant, opened with the data folder's key. */
async function storedGrant(s: Setup) {
  const user = (await s.store.loadUsers()).find((u) => u.githubId === OWNER_ID);
  assert.ok(user);
  return openGrant(await sealKeyOf(s.dataDir), OWNER_ID, user.sealedToken);
}

/** Replaces the owner's stored grant with one sealed as before T-06: no scopes recorded. */
async function storeUnscopedGrant(s: Setup, token: string, expiresAt: number | null = null): Promise<void> {
  const user = (await s.store.loadUsers()).find((u) => u.githubId === OWNER_ID);
  assert.ok(user);
  await s.store.saveUser({ ...user, sealedToken: sealGrant(await sealKeyOf(s.dataDir), OWNER_ID, { token, expiresAt }) });
}

/** Waits (bounded) until `count` lines are logged. */
async function logged(s: Setup, count: number): Promise<string[]> {
  const deadline = Date.now() + 5000;
  while (s.logs.length < count) {
    if (Date.now() > deadline) throw new Error(`logged only: ${s.logs.join(" | ")}`);
    await pause(5);
  }
  return s.logs;
}

const userLookups = (github: FakeGitHub) => github.requests.filter((r) => r.path === "/user").length;

test("scopesOf reads GitHub's header and token forms, sorted and without repeats; anything malformed is unknown (T-06)", () => {
  assert.deepEqual(scopesOf("repo, read:org"), ["read:org", "repo"]);
  assert.deepEqual(scopesOf("repo,read:org"), ["read:org", "repo"]);
  assert.deepEqual(scopesOf(" repo ,repo, gist "), ["gist", "repo"]);
  assert.deepEqual(scopesOf(""), [], "a token without scopes");
  for (const bad of [undefined, null, 7, "repo, <script>", "repo;read:org", "Repo", "x".repeat(41), Array.from({ length: 51 }, (_, i) => `s${i}`).join(",")]) {
    assert.equal(scopesOf(bad), null, String(bad));
  }
  assert.equal(scopesLine(["read:org", "repo"], "sign-in"), SCOPES_LINE);
  assert.equal(scopesLine([], "stored grant"), "github scopes: none (stored grant)");
  assert.equal(scopesLine(null, "sign-in"), "github scopes: unknown (sign-in)");
});

test("a grant seals its scopes with the token: recorded, unknown (null) or never recorded open as sealed; bad scopes refuse the grant (T-06, A-22)", () => {
  const key = randomBytes(32);
  for (const grant of [
    { token: "gho_example", expiresAt: null, scopes: ["read:org", "repo"] },
    { token: "gho_example", expiresAt: 1_800_000_000_000, scopes: [] },
    { token: "gho_example", expiresAt: null, scopes: null },
    { token: "gho_example", expiresAt: null },
  ]) {
    const sealed = sealGrant(key, OWNER_ID, grant);
    assert.ok(!sealed.includes("repo") && !sealed.includes("read:org"), "scopes are sealed, not readable");
    assert.deepEqual(openGrant(key, OWNER_ID, sealed), grant, JSON.stringify(grant));
  }
  for (const scopes of [["Repo"], ["repo", ""], ["x".repeat(41)]]) assert.equal(openGrant(key, OWNER_ID, sealGrant(key, OWNER_ID, { token: "gho_x", expiresAt: null, scopes })), undefined);
});

test("the owner's sign-in records the scopes GitHub reports for the token, prefers X-OAuth-Scopes, and logs one line without the token (T-06)", async () => {
  const s = await setup();
  await signedIn(s);
  assert.deepEqual(s.logs, [SCOPES_LINE]);
  assert.deepEqual((await storedGrant(s))?.scopes, ["read:org", "repo"]);
  const saved = await readFile(join(s.dataDir, IDENTITY_FILE), "utf8");
  assert.ok(!saved.includes("read:org"), "the scopes are sealed with the token (A-22)");

  // X-OAuth-Scopes is what GitHub's API grants the token; the token answer's `scope` is the fallback.
  const cases: Array<[Partial<Pick<FakeGitHub, "grantScopes" | "tokenScope" | "scopesHeader">>, string, string[] | null]> = [
    [{ grantScopes: "repo", tokenScope: false }, "github scopes: repo (sign-in)", ["repo"]],
    [{ grantScopes: "gist,repo,read:org", scopesHeader: false }, "github scopes: gist read:org repo (sign-in)", ["gist", "read:org", "repo"]],
    [{ grantScopes: "", tokenScope: true }, "github scopes: none (sign-in)", []],
    [{ grantScopes: undefined, tokenScope: false, scopesHeader: false }, "github scopes: unknown (sign-in)", null],
  ];
  for (const [settings, line, scopes] of cases) {
    Object.assign(s.github, { grantScopes: undefined, tokenScope: true, scopesHeader: true }, settings);
    s.logs.length = 0;
    await signedIn(s);
    assert.deepEqual(s.logs, [line], JSON.stringify(settings));
    assert.deepEqual((await storedGrant(s))?.scopes, scopes, JSON.stringify(settings));
    assert.equal(s.identity.tokenFor(OWNER_ID), s.github.issuedTokens.at(-1), "the grant works whatever GitHub says about scopes");
  }
  // A not-admitted account's scopes are never logged: its token is dropped.
  s.logs.length = 0;
  await signIn(s, { as: STRANGER.id });
  assert.deepEqual(s.logs, ["sign-in not admitted"]);
  assert.equal(userLookups(s.github), 6, "one GET /user per sign-in");
  for (const line of s.logs) for (const secret of [...s.github.issuedTokens, ...s.github.deviceCodes]) assert.ok(!line.includes(secret));
});

test("a stored grant from before scopes were recorded is checked once with GET /user when Identity opens, then sealed with its scopes (T-06)", async () => {
  const s = await setup();
  await signedIn(s);
  const token = s.github.issuedTokens[0] ?? "";
  await storeUnscopedGrant(s, token);
  s.logs.length = 0;
  const lookups = userLookups(s.github);
  const again = await s.reopen();
  assert.deepEqual(await logged(s, 1), ["github scopes: read:org repo (stored grant)"]);
  assert.equal(userLookups(s.github), lookups + 1);
  assert.equal(again.tokenFor(OWNER_ID), token, "the same token, still usable");
  const deadline = Date.now() + 5000;
  while ((await storedGrant(s))?.scopes === undefined && Date.now() < deadline) await pause(5);
  assert.deepEqual(await storedGrant(s), { token, expiresAt: null, scopes: ["read:org", "repo"] }, "sealed again with the scopes, same token and expiry");

  const third = await s.reopen();
  await pause(50);
  assert.equal(userLookups(s.github), lookups + 1, "a recorded grant is not checked again");
  assert.deepEqual(s.logs, ["github scopes: read:org repo (stored grant)"]);
  assert.equal(third.tokenFor(OWNER_ID), token);
  for (const line of s.logs) assert.ok(!line.includes(token));
  assert.deepEqual(
    [...new Set(s.github.requests.map((r) => `${r.method} ${r.path}`))],
    ["POST /login/device/code", "POST /login/oauth/access_token", "GET /user"],
    "the check only reads GitHub",
  );
});

test("the stored-grant check: a missing header records unknown once; a refused token, another account or no GitHub change nothing and log a code; expired grants are not checked (T-06)", async () => {
  const s = await setup();
  await signIn(s, { as: STRANGER.id }); // the fake now knows a token that is not the owner's
  const strangers = s.github.issuedTokens[0] ?? "";
  await signedIn(s);
  const token = s.github.issuedTokens[1] ?? "";

  s.github.scopesHeader = false;
  await storeUnscopedGrant(s, token);
  s.logs.length = 0;
  await s.reopen();
  assert.deepEqual(await logged(s, 1), ["github scopes: unknown (stored grant)"]);
  const deadline = Date.now() + 5000;
  while ((await storedGrant(s))?.scopes === undefined && Date.now() < deadline) await pause(5);
  assert.equal((await storedGrant(s))?.scopes, null, "recorded as unknown");
  const lookups = userLookups(s.github);
  await s.reopen();
  await pause(50);
  assert.equal(userLookups(s.github), lookups, "and not asked again");
  s.github.scopesHeader = true;

  const refusals: Array<[string, string]> = [
    ["gho_unknown_to_github_000000000000", "github scopes check failed: user-http-401"],
    [strangers, "github scopes check failed: user-mismatch"],
  ];
  for (const [held, line] of refusals) {
    await storeUnscopedGrant(s, held);
    s.logs.length = 0;
    const opened = await s.reopen();
    assert.deepEqual(await logged(s, 1), [line]);
    assert.equal(opened.tokenFor(OWNER_ID), held, "the grant is left as it was");
    assert.equal((await storedGrant(s))?.scopes, undefined, "nothing recorded");
    for (const shown of s.logs) assert.ok(!shown.includes(held));
  }

  await storeUnscopedGrant(s, token, s.clock.at - 1);
  s.logs.length = 0;
  const before = userLookups(s.github);
  assert.equal((await s.reopen()).tokenFor(OWNER_ID), "expired");
  await pause(50);
  assert.equal(userLookups(s.github), before, "an expired grant is not checked");
  assert.deepEqual(s.logs, []);

  await storeUnscopedGrant(s, token);
  await s.github.close();
  s.logs.length = 0;
  await s.reopen();
  assert.deepEqual(await logged(s, 1), ["github scopes check failed: unreachable"]);
  assert.equal((await storedGrant(s))?.scopes, undefined, "checked again at the next start");
});

test("close() during the stored-grant check logs nothing and records nothing (T-06)", async () => {
  const s = await setup();
  await signedIn(s);
  await storeUnscopedGrant(s, s.github.issuedTokens[0] ?? "");
  s.github.delayMs = 300;
  s.logs.length = 0;
  const lookups = userLookups(s.github);
  const opened = await s.reopen();
  const deadline = Date.now() + 5000;
  while (userLookups(s.github) === lookups && Date.now() < deadline) await pause(5);
  opened.close();
  await pause(400);
  assert.deepEqual(s.logs, []);
  assert.equal((await storedGrant(s))?.scopes, undefined);
});

test("a sign-in during the stored-grant check's save is the grant that stays: Identity's grant writes reach the store in order (T-06)", async () => {
  let hold: Promise<void> | undefined;
  let held = 0;
  let saved = 0;
  const s = await setup({
    store: (files) => ({
      ...files,
      saveUser: async (user) => {
        const gate = hold;
        hold = undefined;
        if (gate) {
          held++;
          await gate;
        }
        await files.saveUser(user);
        saved++;
      },
    }),
  });
  await signedIn(s);
  const old = s.github.issuedTokens[0] ?? "";
  await storeUnscopedGrant(s, old);
  let release = () => {};
  hold = new Promise((resolve) => (release = resolve));
  const before = saved;
  const again = await s.reopen();
  const deadline = Date.now() + 5000;
  while (held === 0 && Date.now() < deadline) await pause(5);
  assert.equal(held, 1, "the check's save is waiting on the store");
  await signedIn(s, again);
  const fresh = s.github.issuedTokens.at(-1) ?? "";
  assert.notEqual(fresh, old);
  release();
  while (saved < before + 2 && Date.now() < deadline) await pause(5);
  assert.equal(saved, before + 2, "both saves reached the store");
  assert.equal((await storedGrant(s))?.token, fresh, "the newer sign-in's grant is stored, not the checked one");
  assert.equal((await s.reopen()).tokenFor(OWNER_ID), fresh, "and kept across a restart");
});

test("the stored-grant check asks GitHub only about the owner's grant, never another account's (T-06, A-19)", async () => {
  const s = await setup();
  await signIn(s, { as: STRANGER.id });
  const strangers = s.github.issuedTokens[0] ?? "";
  const key = await sealKeyOf(s.dataDir);
  await s.store.saveUser({ githubId: STRANGER.id, login: STRANGER.login, avatarUrl: "", sealedToken: sealGrant(key, STRANGER.id, { token: strangers, expiresAt: null }), updatedAt: new Date(s.clock.at).toISOString() });
  s.logs.length = 0;
  const lookups = userLookups(s.github);
  await s.reopen();
  await pause(50);
  assert.equal(userLookups(s.github), lookups, "no GET /user with a stored token that is not the owner's");
  assert.deepEqual(s.logs, []);
});