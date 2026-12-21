// `npm run test:pg`: Main over the Postgres store (C-01, C-05, C-09, C-10) against the throwaway
// database: two servers migrating at once (A-15), startup refusals, the one-time import of v0.2
// files (A-17), a failed import transaction and a failed rename after it, and a database outage
// with recovery (A-18), signed in through the fake GitHub (C-11). The adapter is the real one
// over a scripted SDK; ports are in 4100-4199.
import assert from "node:assert/strict";
import { subscribe } from "node:diagnostics_channel";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SECRET_KEY_FILE } from "../../src/identity/identity.ts";
import { runCli } from "../../src/main.ts";
import { RESTART_NOTICE, RESUME_NOTICE } from "../../src/sessions/sessions.ts";
import { importFiles } from "../../src/store/import.ts";
import { STORE_UNAVAILABLE } from "../../src/web/web.ts";
import { openPostgresStore } from "../../src/store/postgres-store.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { fakeIo, freePort, stopCli } from "../support/cli.ts";
import type { FakeIo } from "../support/cli.ts";
import { testDataDir } from "../support/isolation.ts";
import { writeTestCertificate } from "../support/tls.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate } from "../support/scripted-agent.ts";
import type { ScriptedSdkOptions } from "../support/scripted-sdk.ts";
import { assertPortReleased, request } from "../support/server-fixture.ts";
import type { RequestOptions } from "../support/server-fixture.ts";
import { OWNER, SCOPES_LINE, STRANGER, sessionCookieHeader, signInFlow, startGitHub } from "../support/sign-in.ts";
import type { FakeGitHub } from "../support/fake-github.ts";
import { OWNER_ID, formatOne, storedSession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";
import { openTestDatabase } from "./database.ts";
import type { TestDatabase } from "./database.ts";

/** Off loopback for Archon-Lite, yet on this machine only. */
const OFF_LOOPBACK = "127.0.0.2";
const ID_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ID_B = "bbbbbbbb-0000-4000-8000-000000000002";

let db: TestDatabase;
const removals: Array<() => Promise<void>> = [];
/** v0.3's tokens file; v0.4 neither imports nor renames it. */
const V03_TOKENS_FILE = "access-tokens.json";
const running: FakeIo[] = [];

before(async () => {
  db = await openTestDatabase();
});

after(async () => {
  for (const io of running) await stopCli(io);
  for (const remove of removals) await remove();
  await db?.reset();
  await db?.close();
});

async function tempDir(): Promise<string> {
  const data = await testDataDir();
  removals.push(data.remove);
  return data.dir;
}

/** Starts the command line on the Postgres store; the caller checks the outcome. */
async function start(dataDir: string, port: number, extra: Record<string, string> = {}, sdk: ScriptedSdkOptions = {}): Promise<FakeIo> {
  const io = fakeIo(
    {
    ARCHON_STORE: "postgres",
    ARCHON_DATABASE_URL: db.settings.url,
    ARCHON_DATABASE_PASSWORD_FILE: db.settings.passwordFile,
    ARCHON_PORT: String(port),
    ARCHON_DATA_DIR: dataDir,
    ...extra,
    },
    sdk,
  );
  running.push(io);
  await runCli(io);
  return io;
}

/** A fake GitHub for a server on host:port, and the settings that point Main at it over HTTPS (A-20: off loopback needs TLS). */
async function gitHubFor(_port: number, host = OFF_LOOPBACK): Promise<{ github: FakeGitHub; env: Record<string, string>; ca: Buffer }> {
  const github = await startGitHub([OWNER, STRANGER]);
  removals.push(() => github.close());
  const tls = await writeTestCertificate(await tempDir(), [host]);
  return {
    github,
    env: { ARCHON_HOST: host, ARCHON_GITHUB_OAUTH_URL: github.url, ARCHON_GITHUB_API_URL: github.url, ARCHON_TLS_CERT_FILE: tls.certFile, ARCHON_TLS_KEY_FILE: tls.keyFile },
    ca: tls.pair.cert,
  };
}

/** Why Identity's GitHub calls failed, from undici's diagnostics channel (it logs only a code). */
const fetchErrors: string[] = [];
subscribe("undici:request:error", (message) => {
  const error: unknown = Reflect.get(Object(message), "error");
  const cause: unknown = error instanceof Error ? (error.cause ?? error) : error;
  fetchErrors.push(cause instanceof Error ? `${cause.name} ${Reflect.get(cause, "code") ?? ""} ${cause.message}` : String(cause));
});

/** Signs the owner in off loopback; the Cookie header for that browser session. */
async function signIn(port: number, github: FakeGitHub, io: FakeIo, ca: Buffer): Promise<{ Cookie: string }> {
  fetchErrors.length = 0;
  const result = await signInFlow(port, github, {}, { address: OFF_LOOPBACK, ca });
  const calls = github.requests.map((r) => `${r.method} ${r.path}`).join(", ");
  assert.ok(result.cookie, `signed in: ${result.final.status}; server log: ${io.failed.join(" | ")}; GitHub saw: ${calls}; fetch errors: ${fetchErrors.join(" | ")}`);
  return { Cookie: sessionCookieHeader(result.cookie) };
}

/** Polls an asynchronous condition for up to ten seconds. */
async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Occurrences in what a page shows, not in the view it keeps for its script (M-23). */
const count = (text: string, part: string) => text.replace(/ data-view="[^"]*"/, "").split(part).length - 1;

function v02Session(overrides: Partial<StoredSession>): StoredSession {
  return storedSession({ lastActivity: "2026-12-19T08:30:00.000Z", ...overrides });
}

/** A v0.2 data folder: sessions A (idle, an old notice) and B (cut off mid-reply), one bad file, and a v0.3 tokens file. */
async function v02Files(dataDir: string): Promise<{ bad: string }> {
  await mkdir(join(dataDir, "sessions"));
  const a = v02Session({
    id: ID_A,
    title: "plums",
    state: "failed",
    messages: [
      { role: "user", text: "remember PLUM" },
      { role: "notice", text: "Copilot could not be reached. Check the network and send again." },
    ],
    sdkSessionId: "sdk-a",
  });
  const b = v02Session({
    id: ID_B,
    title: "cut off",
    state: "running",
    messages: [{ role: "user", text: "long one" }],
    partial: "half a reply",
    lastActivity: "2026-12-19T09:00:00.000Z",
    sdkSessionId: "sdk-b",
  });
  for (const s of [a, b]) await writeFile(join(dataDir, "sessions", `${s.id}.json`), JSON.stringify(formatOne(s)));
  const bad = "cccccccc-0000-4000-8000-000000000003.json";
  await writeFile(join(dataDir, "sessions", bad), "{ not json");
  await writeFile(join(dataDir, V03_TOKENS_FILE), JSON.stringify({ version: 1, tokens: [{ hash: "0".repeat(64), expires: Date.now() + 86_400_000 }] }));
  return { bad };
}

test("two servers starting at once on an empty database both serve; the schema is migrated once (A-15)", async () => {
  await db.reset();
  const [one, two] = [await freePort(), await freePort()];
  const ios = await Promise.all([start(await tempDir(), one), start(await tempDir(), two)]);
  try {
    for (const [io, port] of [[ios[0], one], [ios[1], two]] as const) {
      assert.deepEqual(io?.printed, [`Archon-Lite is running at http://127.0.0.1:${port} (Ctrl+C to stop)`]);
      assert.equal((await request(port, { path: "/healthz" })).body, "ok");
    }
    const migrations = await db.query<{ version: number }>("SELECT version FROM schema_migrations");
    assert.deepEqual(migrations, [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    const failed = [...(ios[0]?.failed ?? []), ...(ios[1]?.failed ?? [])];
    assert.deepEqual(failed, ["database schema migrated to version 4 (applied 001, 002, 003, 004)"], "one server applied it");
  } finally {
    for (const io of ios) await stopCli(io);
  }
  assert.deepEqual(ios.map((io) => io.exits), [[0], [0]]);
  await until(async () => (await db.storeConnections()) === 0, "Ctrl+C closes the store's connections");
  await assertPortReleased(one);
  await assertPortReleased(two);
});

test("a newer schema or a wrong password stops startup with one line, before the adapter (C-01)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const port = await freePort();
  const first = await start(dataDir, port);
  await stopCli(first);
  await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (5, '005-future.sql', 'x')");
  const newer = await start(dataDir, port);
  assert.deepEqual(newer.failed, ["archon-lite: the database schema is at version 5, newer than this release knows (4). Deploy a newer release."]);
  assert.deepEqual(newer.exits, [1]);
  assert.equal(newer.agents.length, 0);

  const wrong = join(dataDir, "wrong-password");
  await writeFile(wrong, "certainly-not-the-password\n");
  const refused = await start(dataDir, port, { ARCHON_DATABASE_PASSWORD_FILE: wrong });
  assert.equal(refused.failed.length, 1);
  assert.match(refused.failed[0] ?? "", /^archon-lite: the database at .+ refused the sign-in as \w+ \(28P01\)\. Check ARCHON_DATABASE_PASSWORD_FILE\.$/);
  assert.ok(!refused.failed[0]?.includes("certainly-not"));
  assert.deepEqual(refused.exits, [1]);
  await assertPortReleased(port);
});

test("the first start imports the v0.2 files once, authored by the owner: same links, one restart notice, the SDK ID resumed; files renamed, never deleted (A-17)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const { bad } = await v02Files(dataDir);
  const badBefore = await readFile(join(dataDir, "sessions", bad), "utf8");
  const port = await freePort();
  const { github, env, ca } = await gitHubFor(port);
  const at: RequestOptions = { address: OFF_LOOPBACK, ca };

  const first = await start(dataDir, port, env);
  let cookie = { Cookie: "" };
  try {
    assert.deepEqual(first.failed.filter((l) => !l.startsWith("database schema")), [
      `session file skipped: ${bad} (invalid JSON)`,
      "store import: 2 sessions, 3 messages",
    ]);
    assert.equal(first.printed[0], `Archon-Lite is running at https://${OFF_LOOPBACK}:${port} (Ctrl+C to stop)`);
    const names = (await readdir(dataDir)).sort();
    const moved = names.find((n) => /^sessions\.imported-\d{8}T\d{6}Z$/.test(n));
    assert.ok(moved, `renamed folder in ${names.join(", ")}`);
    assert.ok(names.includes(V03_TOKENS_FILE), "v0.3's tokens file is ignored and left in place");
    assert.ok(!names.includes("sessions") && !names.some((n) => n.startsWith("access-tokens.imported")));
    assert.equal(await readFile(join(dataDir, moved, bad), "utf8"), badBefore, "the skipped file is kept as it was");
    assert.equal((await readdir(join(dataDir, moved))).length, 3, "nothing deleted");

    assert.equal((await request(port, { ...at, headers: { Cookie: "archon_access=TTTT" } })).status, 303, "v0.3 browsers sign in again");
    cookie = await signIn(port, github, first, ca);
    const home = await request(port, { ...at, headers: cookie });
    assert.equal(home.status, 200);
    for (const id of [ID_A, ID_B]) assert.ok(home.body.includes(`href="/sessions/${id}"`), `${id} keeps its link`);
    const cut = (await request(port, { ...at, headers: cookie, path: `/sessions/${ID_B}` })).body;
    assert.match(cut, /half a reply/);
    assert.equal(count(cut, RESTART_NOTICE), 1, "one restart notice");

    const rows = await db.query<{ id: string; created: Date; updated: Date }>("SELECT id, created_at AS created, updated_at AS updated FROM sessions WHERE id = $1", [ID_A]);
    assert.equal(rows[0]?.created.toISOString(), "2026-12-19T08:30:00.000Z", "created at the last activity");
    const notices = await db.query<{ kind: string | null; created: Date }>(
      "SELECT notice_kind AS kind, created_at AS created FROM messages WHERE session_id = $1 ORDER BY seq",
      [ID_A],
    );
    assert.deepEqual(notices.map((m) => [m.kind, m.created.toISOString()]), [
      [null, "2026-12-19T08:30:00.000Z"],
      [null, "2026-12-19T08:30:00.000Z"],
    ]);

    const sent = await request(port, { ...at, headers: cookie, path: `/sessions/${ID_A}/messages`, form: { prompt: "what was it?" } });
    assert.equal(sent.status, 303);
    await until(async () => runsEnded((await request(port, { ...at, headers: cookie, path: `/sessions/${ID_A}` })).body), "the reply");
    assert.deepEqual(first.agents[0]?.sdk.resumes, ["sdk-a"], "the imported SDK ID is resumed");
    const authors = await db.query<{ author: string; n: number }>("SELECT author_github_id::text AS author, count(*)::int AS n FROM sessions GROUP BY 1");
    assert.deepEqual(authors, [{ author: String(OWNER_ID), n: 2 }], "every imported session is the owner's");
  } finally {
    await stopCli(first);
  }

  const again = await start(dataDir, port, env);
  try {
    assert.deepEqual(again.failed, [], "no second import, nothing skipped");
    const page = (await request(port, { ...at, headers: cookie, path: `/sessions/${ID_A}` })).body;
    assert.equal(count(page, "remember PLUM"), 1, "nothing duplicated");
    assert.equal(count(page, RESUME_NOTICE), 1);
    assert.equal(count((await request(port, { ...at, headers: cookie, path: `/sessions/${ID_B}` })).body, RESTART_NOTICE), 1);
  } finally {
    await stopCli(again);
  }
  assert.deepEqual((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM sessions"))[0]?.n, 2);
  await assertPortReleased(port, OFF_LOOPBACK);
});

test("a failed import transaction stops startup with one line and leaves the database and the files as they were (A-17)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  await v02Files(dataDir);
  // PostgreSQL text cannot hold U+0000, so this session's insert fails after the others.
  const poison = v02Session({ id: "dddddddd-0000-4000-8000-000000000004", messages: [{ role: "user", text: "nul \u0000 here" }] });
  await writeFile(join(dataDir, "sessions", `${poison.id}.json`), JSON.stringify(formatOne(poison)));
  const listed = (await readdir(dataDir)).sort();
  /** Main prepares the SDK home, workspace and git folders before it opens the store. */
  const prepared = new Set(["copilot", "workspace", "worktrees", "gitdirs", "git"]);
  const v02Names = async () => (await readdir(dataDir)).filter((name) => !prepared.has(name)).sort();
  const port = await freePort();
  const io = await start(dataDir, port);
  const lines = io.failed.filter((l) => !l.startsWith("database schema") && !l.startsWith("session file skipped"));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0] ?? "", new RegExp(`^archon-lite: the import of the v0\\.2 files in .+ failed \\((22021|22P05)\\); they were left as they were\\.$`));
  assert.deepEqual(io.exits, [1]);
  assert.equal(io.agents.length, 0);
  assert.deepEqual(await v02Names(), listed);
  for (const table of ["sessions", "messages", "users", "browser_sessions"]) {
    assert.deepEqual(await db.query(`SELECT 1 FROM ${table}`), [], `${table} is empty`);
  }
  await assertPortReleased(port);
});

test("a rename that fails after the commit only logs; a repeated import is skipped (A-17)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const now = Date.now();
  await v02Files(dataDir);
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  await mkdir(join(dataDir, `sessions.imported-${stamp}`, "occupied"), { recursive: true });
  const database = await openPostgresStore({ url: db.settings.url, passwordFile: db.settings.passwordFile, ownerId: OWNER_ID, log: () => {} });
  try {
    const logs: string[] = [];
    const result = await importFiles({ dataDir, ownerId: OWNER_ID, database, log: (line) => logs.push(line), now: () => now });
    assert.ok(typeof result === "object", String(result));
    assert.deepEqual(result.renamed, []);
    assert.deepEqual(logs.slice(1, 2), ["store import: 2 sessions, 3 messages"]);
    assert.equal(logs.length, 3);
    assert.match(stamp, /^\d{8}T\d{6}Z$/);
    assert.match(logs[2] ?? "", new RegExp(`^store import: could not rename sessions to sessions\\.imported-${stamp} \\([A-Z]+\\); the rows are imported and will not be imported again$`));
    assert.ok((await stat(join(dataDir, "sessions"))).isDirectory(), "the folder stays");
    assert.ok((await stat(join(dataDir, V03_TOKENS_FILE))).isFile(), "the v0.3 tokens file is left alone");
    assert.deepEqual((await database.loadAll()).map((s) => s.authorId), [OWNER_ID, OWNER_ID]);

    const repeat: string[] = [];
    assert.equal(await importFiles({ dataDir, ownerId: OWNER_ID, database, log: (line) => repeat.push(line), now: () => now }), "skipped");
    assert.deepEqual(repeat.slice(-1), ["store import: skipped; the database already has sessions"]);
    assert.equal((await database.loadAll()).length, 2);
    assert.deepEqual(await database.loadBrowserSessions(), []);
  } finally {
    await database.close();
  }
});

test("Flow 5: during a database outage health, pages and cookies keep working; new prompts get 503 and nothing runs; a run in flight finishes in memory, logs codes and catches up on the next change; the identical retry runs once (A-18, A-30)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const port = await freePort();
  const { github, env, ca } = await gitHubFor(port);
  const at: RequestOptions = { address: OFF_LOOPBACK, ca };
  const hold = createGate();
  const first = await start(dataDir, port, env, {
    turn: (prompt) =>
      prompt === "in flight"
        ? { events: [], hold: hold.promise, reply: { data: { content: "Reply: in flight" } } }
        : { reply: { data: { content: `Reply: ${prompt}` } } },
  });
  const sdk = () => first.agents[0]?.sdk.sent.map((s) => s.prompt) ?? [];
  const key = (await readFile(join(dataDir, SECRET_KEY_FILE), "utf8")).trim();
  const page = async (cookie: Record<string, string>, path: string) => {
    let body = "";
    await until(async () => runsEnded((body = (await request(port, { ...at, headers: cookie, path })).body)), path);
    return body;
  };
  const signedIn = await signIn(port, github, first, ca);
  const created = await request(port, { ...at, headers: signedIn, path: "/sessions", form: { prompt: "before the outage" } });
  const path = String(created.headers.location);
  const id = path.slice("/sessions/".length);
  await page(signedIn, path);
  assert.equal((await request(port, { ...at, headers: signedIn, path: `${path}/messages`, form: { prompt: "in flight" } })).status, 303);
  await waitFor(() => sdk().includes("in flight"), "the run in flight");
  first.failed.length = 0;

  await db.query("ALTER TABLE browser_sessions RENAME TO browser_sessions_away");
  await db.query("ALTER TABLE sessions RENAME TO sessions_away");
  await db.terminateStoreConnections();
  const requestId = "8d1f3c2e-5b6a-4c7d-9e8f-0a1b2c3d4e5f";
  const retry = { ...at, headers: signedIn, path: `${path}/messages`, form: { prompt: "during the outage", requestId } };
  let during: Record<string, string> = {};
  try {
    assert.equal((await request(port, { ...at, path: "/healthz" })).body, "ok", "health does not touch the database");
    assert.equal((await request(port, { ...at, headers: signedIn })).status, 200, "a signed-in browser stays signed in");
    assert.equal((await request(port, { ...at, headers: signedIn, path })).status, 200, "an open page keeps working");
    during = await signIn(port, github, first, ca);
    assert.equal((await request(port, { ...at, headers: during })).status, 200, "a new sign-in works until the restart");

    const refused = await request(port, retry);
    assert.equal(refused.status, 503);
    assert.ok(refused.body.includes(`<p class="error" role="alert">${STORE_UNAVAILABLE}</p>`), "the fixed retryable message");
    assert.ok(refused.body.includes(">during the outage</textarea>"), "the draft is kept");
    assert.ok(refused.body.includes(`name="requestId" value="${requestId}"`), "with its request ID");
    const fresh = await request(port, { ...at, headers: signedIn, path: "/sessions", form: { prompt: "a new session" } });
    assert.equal(fresh.status, 503, "no new session either");
    assert.ok(fresh.body.includes(STORE_UNAVAILABLE));
    assert.ok(!fresh.body.includes("a new session</span>"), "nothing listed");

    // The run already executing finishes its reply in memory; its saves fail with a code.
    hold.release();
    const finished = await page(signedIn, path);
    assert.equal(count(finished, '<div class="text">Reply: in flight</div>'), 1);
    assert.ok(!finished.includes("during the outage</div>"), "the refused prompt was never added");
    assert.deepEqual(sdk(), ["before the outage", "in flight"], "nothing ran for the refused prompts");
    await waitFor(() => first.failed.some((l) => l === `session ${id} save failed: 42P01`), "the failed save line");
    assert.deepEqual(first.failed.filter((l) => l.startsWith("sign-in save failed:")), ["sign-in save failed: 42P01"]);
    // The sign-in during the outage logs its granted scopes once (T-06), never the token.
    assert.deepEqual(first.failed.filter((l) => l.startsWith("github scopes:")), [SCOPES_LINE]);
    for (const line of first.failed.filter((l) => l !== SCOPES_LINE)) {
      assert.match(line, /^(session [0-9a-f-]{36} save failed: [0-9A-Z]{5}|sign-in save failed: 42P01|database connection lost \([0-9A-Z]+\))$/);
    }
  } finally {
    await db.query("ALTER TABLE sessions_away RENAME TO sessions");
    await db.query("ALTER TABLE browser_sessions_away RENAME TO browser_sessions");
  }
  const failedSaves = first.failed.length;
  const accepted = await request(port, retry);
  assert.equal(accepted.status, 303, "the identical retry is accepted once the database is back");
  assert.equal(accepted.headers.location, path);
  await page(signedIn, path);
  const repeat = await request(port, retry);
  assert.equal(repeat.status, 303, "a repeat of it is the same acceptance");
  assert.equal(repeat.headers.location, path);
  assert.deepEqual(sdk(), ["before the outage", "in flight", "during the outage"], "the retry ran once");
  await stopCli(first);
  assert.deepEqual(first.exits, [0]);
  assert.equal(first.failed.length, failedSaves, "saves work again");

  const second = await start(dataDir, port, env);
  try {
    assert.deepEqual(second.failed, []);
    const restored = await page(signedIn, path);
    for (const text of ["before the outage", "Reply: before the outage", "in flight", "Reply: in flight", "during the outage", "Reply: during the outage"]) {
      assert.equal(count(restored, `<div class="text">${text}</div>`), 1, text);
    }
    assert.ok(!restored.includes("a new session"), "the refused session was never saved");
    assert.equal((await request(port, { ...at, headers: during })).headers.location, "/signin", "the sign-in that was not saved ends at the restart");
  } finally {
    await stopCli(second);
  }
  const secrets = [key, signedIn.Cookie.split("=")[1] ?? "-", during.Cookie?.split("=")[1] ?? "-", ...github.issuedTokens];
  for (const line of [...first.failed, ...second.failed, ...first.printed, ...second.printed]) {
    assert.ok(!secrets.some((secret) => line.includes(secret)), "no key, cookie or token in the output");
  }
  await assertPortReleased(port, OFF_LOOPBACK);
});
