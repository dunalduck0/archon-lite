// `npm run test:pg`: Main over the Postgres store (C-01, C-05, C-06, C-09) against the throwaway
// database: two servers migrating at once (A-15), startup refusals, the one-time import of v0.2
// files (A-17), a failed import transaction and a failed rename after it, and a database outage
// with recovery (A-18). The adapter is the real one over a scripted SDK; ports are in 4100-4199.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { KEY_FILE } from "../../src/access/access.ts";
import { runCli } from "../../src/main.ts";
import { RESTART_NOTICE, RESUME_NOTICE } from "../../src/sessions/sessions.ts";
import { TOKENS_FILE } from "../../src/store/file-store.ts";
import { importFiles } from "../../src/store/import.ts";
import { openPostgresStore } from "../../src/store/postgres-store.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { fakeIo, freePort, stopCli } from "../support/cli.ts";
import type { FakeIo } from "../support/cli.ts";
import { testDataDir } from "../support/isolation.ts";
import { assertPortReleased, request } from "../support/server-fixture.ts";
import type { RequestOptions } from "../support/server-fixture.ts";
import { storedSession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";
import { openTestDatabase } from "./database.ts";
import type { TestDatabase } from "./database.ts";

/** Off loopback for Archon-Lite (Access on), yet on this machine only. */
const OFF_LOOPBACK = "127.0.0.2";
const ID_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ID_B = "bbbbbbbb-0000-4000-8000-000000000002";

let db: TestDatabase;
const removals: Array<() => Promise<void>> = [];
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
async function start(dataDir: string, port: number, extra: Record<string, string> = {}): Promise<FakeIo> {
  const io = fakeIo({
    ARCHON_STORE: "postgres",
    ARCHON_DATABASE_URL: db.settings.url,
    ARCHON_DATABASE_PASSWORD_FILE: db.settings.passwordFile,
    ARCHON_PORT: String(port),
    ARCHON_DATA_DIR: dataDir,
    ...extra,
  });
  running.push(io);
  await runCli(io);
  return io;
}

/** Polls an asynchronous condition for up to ten seconds. */
async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const token = (n: number) => `${"T".repeat(42)}${n}`;
const count = (text: string, part: string) => text.split(part).length - 1;

function v02Session(overrides: Partial<StoredSession>): StoredSession {
  return storedSession({ lastActivity: "2026-12-19T08:30:00.000Z", ...overrides });
}

/** A v0.2 data folder: sessions A (idle, an old notice) and B (cut off mid-reply), one bad file, and the tokens file. */
async function v02Files(dataDir: string, now = Date.now()): Promise<{ bad: string }> {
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
  for (const s of [a, b]) await writeFile(join(dataDir, "sessions", `${s.id}.json`), JSON.stringify(s));
  const bad = "cccccccc-0000-4000-8000-000000000003.json";
  await writeFile(join(dataDir, "sessions", bad), "{ not json");
  await writeFile(
    join(dataDir, TOKENS_FILE),
    JSON.stringify({ version: 1, tokens: [{ hash: sha256(token(1)), expires: now + 86_400_000 }, { hash: sha256(token(2)), expires: now - 1 }] }),
  );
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
    assert.deepEqual(migrations, [{ version: 1 }]);
    const failed = [...(ios[0]?.failed ?? []), ...(ios[1]?.failed ?? [])];
    assert.deepEqual(failed, ["database schema migrated to version 1 (applied 001)"], "one server applied it");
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
  await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (2, '002-future.sql', 'x')");
  const newer = await start(dataDir, port);
  assert.deepEqual(newer.failed, ["archon-lite: the database schema is at version 2, newer than this release knows (1). Deploy a newer release."]);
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

test("the first start imports the v0.2 files once: same links, one restart notice, the SDK ID resumed, cookies kept; files renamed, never deleted (A-17)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const { bad } = await v02Files(dataDir);
  const badBefore = await readFile(join(dataDir, "sessions", bad), "utf8");
  const port = await freePort();
  const at: RequestOptions = { address: OFF_LOOPBACK };
  const cookie = { Cookie: `archon_access=${token(1)}` };

  const first = await start(dataDir, port, { ARCHON_HOST: OFF_LOOPBACK });
  try {
    assert.deepEqual(first.failed.filter((l) => !l.startsWith("database schema")), [
      `session file skipped: ${bad} (invalid JSON)`,
      "store import: 2 sessions, 3 messages, 1 tokens",
    ]);
    assert.equal(first.printed[0], `Archon-Lite is running at http://${OFF_LOOPBACK}:${port} (Ctrl+C to stop)`);
    const names = (await readdir(dataDir)).sort();
    const moved = names.find((n) => /^sessions\.imported-\d{8}T\d{6}Z$/.test(n));
    assert.ok(moved, `renamed folder in ${names.join(", ")}`);
    assert.ok(names.includes(`access-tokens.imported-${moved.slice("sessions.imported-".length)}.json`), "the tokens file is renamed with the same stamp");
    assert.ok(!names.includes("sessions") && !names.includes(TOKENS_FILE));
    assert.equal(await readFile(join(dataDir, moved, bad), "utf8"), badBefore, "the skipped file is kept as it was");
    assert.equal((await readdir(join(dataDir, moved))).length, 3, "nothing deleted");

    const home = await request(port, { ...at, headers: cookie });
    assert.equal(home.status, 200, "the imported cookie signs in");
    assert.equal((await request(port, { ...at, headers: { Cookie: `archon_access=${token(2)}` } })).status, 401, "expired tokens are not imported");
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
    await until(async () => !(await request(port, { ...at, headers: cookie, path: `/sessions/${ID_A}` })).body.includes("Copilot is replying"), "the reply");
    assert.deepEqual(first.agents[0]?.sdk.resumes, ["sdk-a"], "the imported SDK ID is resumed");
  } finally {
    await stopCli(first);
  }

  const again = await start(dataDir, port, { ARCHON_HOST: OFF_LOOPBACK });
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
  await writeFile(join(dataDir, "sessions", `${poison.id}.json`), JSON.stringify(poison));
  const listed = (await readdir(dataDir)).sort();
  /** Main prepares the SDK home and workspace before it opens the store. */
  const v02Names = async () => (await readdir(dataDir)).filter((name) => name !== "copilot" && name !== "workspace").sort();
  const port = await freePort();
  const io = await start(dataDir, port);
  const lines = io.failed.filter((l) => !l.startsWith("database schema") && !l.startsWith("session file skipped"));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0] ?? "", new RegExp(`^archon-lite: the import of the v0\\.2 files in .+ failed \\((22021|22P05)\\); they were left as they were\\.$`));
  assert.deepEqual(io.exits, [1]);
  assert.equal(io.agents.length, 0);
  assert.deepEqual(await v02Names(), listed);
  for (const table of ["sessions", "messages", "access_tokens"]) {
    assert.deepEqual(await db.query(`SELECT 1 FROM ${table}`), [], `${table} is empty`);
  }
  await assertPortReleased(port);
});

test("a rename that fails after the commit only logs; a repeated import is skipped (A-17)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const now = Date.now();
  await v02Files(dataDir, now);
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  for (const taken of [`sessions.imported-${stamp}`, `access-tokens.imported-${stamp}.json`]) {
    await mkdir(join(dataDir, taken, "occupied"), { recursive: true });
  }
  const database = await openPostgresStore({ url: db.settings.url, passwordFile: db.settings.passwordFile, log: () => {} });
  try {
    const logs: string[] = [];
    const result = await importFiles({ dataDir, database, log: (line) => logs.push(line), now: () => now });
    assert.ok(typeof result === "object", String(result));
    assert.deepEqual(result.renamed, []);
    assert.deepEqual(logs.slice(1, 2), ["store import: 2 sessions, 3 messages, 1 tokens"]);
    assert.equal(logs.length, 4);
    assert.match(stamp, /^\d{8}T\d{6}Z$/);
    assert.match(logs[2] ?? "", new RegExp(`^store import: could not rename sessions to sessions\\.imported-${stamp} \\([A-Z]+\\); the rows are imported and will not be imported again$`));
    assert.match(logs[3] ?? "", new RegExp(`^store import: could not rename access-tokens\\.json to access-tokens\\.imported-${stamp}\\.json \\([A-Z]+\\)`));
    assert.ok((await stat(join(dataDir, "sessions"))).isDirectory(), "the folder stays");
    assert.equal((await database.loadAll()).length, 2);

    const repeat: string[] = [];
    assert.equal(await importFiles({ dataDir, database, log: (line) => repeat.push(line), now: () => now }), "skipped");
    assert.deepEqual(repeat.slice(-1), ["store import: skipped; the database already has sessions"]);
    assert.equal((await database.loadAll()).length, 2);
    assert.equal((await database.loadTokens()).length, 1);
  } finally {
    await database.close();
  }
});

test("a database outage: health, chat and signed-in browsers keep working; saves log codes; after recovery the next change saves everything (A-18)", async () => {
  await db.reset();
  const dataDir = await tempDir();
  const port = await freePort();
  const at: RequestOptions = { address: OFF_LOOPBACK };
  const first = await start(dataDir, port, { ARCHON_HOST: OFF_LOOPBACK });
  const key = (await readFile(join(dataDir, KEY_FILE), "utf8")).trim();
  const signIn = async () => {
    const res = await request(port, { ...at, path: "/access", form: { key } });
    assert.equal(res.status, 303);
    return { Cookie: String(res.headers["set-cookie"]?.[0]).split(";")[0] ?? "" };
  };
  const page = async (cookie: Record<string, string>, path: string) => {
    let body = "";
    await until(async () => !(body = (await request(port, { ...at, headers: cookie, path })).body).includes("Copilot is replying"), path);
    return body;
  };
  const signedIn = await signIn();
  const created = await request(port, { ...at, headers: signedIn, path: "/sessions", form: { prompt: "before the outage" } });
  const path = String(created.headers.location);
  const id = path.slice("/sessions/".length);
  await page(signedIn, path);
  first.failed.length = 0;

  await db.query("ALTER TABLE access_tokens RENAME TO access_tokens_away");
  await db.query("ALTER TABLE sessions RENAME TO sessions_away");
  await db.terminateStoreConnections();
  let during: Record<string, string> = {};
  try {
    assert.equal((await request(port, { ...at, path: "/healthz" })).body, "ok", "health does not touch the database");
    assert.equal((await request(port, { ...at, headers: signedIn })).status, 200, "a signed-in browser stays signed in");
    during = await signIn();
    assert.equal((await request(port, { ...at, headers: during })).status, 200, "a new sign-in works until the restart");
    assert.equal((await request(port, { ...at, headers: signedIn, path: `${path}/messages`, form: { prompt: "during the outage" } })).status, 303);
    assert.match(await page(signedIn, path), /Reply: during the outage/);
    await waitFor(() => first.failed.some((l) => l === `session ${id} save failed: 42P01`), "the failed save line");
    assert.equal(first.failed.filter((l) => l.startsWith("access token save failed:")).length, 1);
    assert.ok(first.failed.includes("access token save failed: 42P01"), first.failed.join("\n"));
    for (const line of first.failed) {
      assert.match(line, /^(session [0-9a-f-]{36} save failed: [0-9A-Z]{5}|access token save failed: 42P01|database connection lost \([0-9A-Z]+\))$/);
    }
  } finally {
    await db.query("ALTER TABLE sessions_away RENAME TO sessions");
    await db.query("ALTER TABLE access_tokens_away RENAME TO access_tokens");
  }
  const failedSaves = first.failed.length;
  assert.equal((await request(port, { ...at, headers: signedIn, path: `${path}/messages`, form: { prompt: "after recovery" } })).status, 303);
  await page(signedIn, path);
  await stopCli(first);
  assert.deepEqual(first.exits, [0]);
  assert.equal(first.failed.length, failedSaves, "saves work again");

  const second = await start(dataDir, port, { ARCHON_HOST: OFF_LOOPBACK });
  try {
    assert.deepEqual(second.failed, []);
    const restored = await page(signedIn, path);
    for (const text of ["before the outage", "during the outage", "Reply: during the outage", "after recovery", "Reply: after recovery"]) {
      assert.equal(count(restored, `<div class="text">${text}</div>`), 1, text);
    }
    assert.equal((await request(port, { ...at, headers: during })).status, 401, "the sign-in that was not saved ends at the restart");
  } finally {
    await stopCli(second);
  }
  for (const line of [...first.failed, ...second.failed, ...first.printed, ...second.printed]) {
    assert.ok(!line.includes(key) && !line.includes(signedIn.Cookie.slice("archon_access=".length)), "no key or token in the output");
  }
  await assertPortReleased(port, OFF_LOOPBACK);
});
