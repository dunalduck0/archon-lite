// `npm run test:pg`: the C-08 Postgres store against a real PostgreSQL 17 throwaway database
// (CI's service container or c1_test in c1-pg): the shared C-05 record checks, migrations
// (A-15) including the v0.3 → v0.4 upgrade, sealed identity rows (A-22), atomic saves (A-10),
// safe refusals (A-05, A-16) and connection loss (A-18).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openGrant, sealGrant } from "../../src/identity/identity.ts";
import { openPostgresStore } from "../../src/store/postgres-store.ts";
import type { PostgresStore } from "../../src/store/postgres-store.ts";
import { StoreError } from "../../src/store/store.ts";
import { testDataDir } from "../support/isolation.ts";
import { storeContract } from "../support/store-contract.ts";
import { OWNER_ID, repositorySession, storedSession } from "../support/store-records.ts";
import { openTestDatabase, testSettings } from "./database.ts";
import type { TestDatabase } from "./database.ts";

let db: TestDatabase;
const open: PostgresStore[] = [];
const removals: Array<() => Promise<void>> = [];

before(async () => {
  db = await openTestDatabase();
});

after(async () => {
  for (const store of open) await store.close();
  for (const remove of removals) await remove();
  await db?.reset();
  await db?.close();
});

async function fresh(): Promise<void> {
  for (const s of open.splice(0)) await s.close();
  await db.reset();
}

async function store(options: { url?: string; passwordFile?: string; migrationsDir?: string } = {}): Promise<{ store: PostgresStore; logs: string[] }> {
  const logs: string[] = [];
  const opened = await openPostgresStore({
    url: options.url ?? db.settings.url,
    passwordFile: options.passwordFile ?? db.settings.passwordFile,
    ownerId: OWNER_ID,
    log: (line) => logs.push(line),
    ...(options.migrationsDir ? { migrationsDir: options.migrationsDir } : {}),
  });
  open.push(opened);
  return { store: opened, logs };
}

async function tempDir(): Promise<string> {
  const data = await testDataDir();
  removals.push(data.remove);
  return data.dir;
}

/** The rejection's message, which must be one line. */
async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /\n/, "one line");
    return error.message;
  }
  assert.fail("expected a refusal");
}

const MIGRATIONS = new URL("../../src/store/migrations/", import.meta.url);

test("test:pg refuses settings that are not a password-free URL of a *_test database (A-08)", () => {
  const env = (url: string) => ({ ARCHON_TEST_DATABASE_URL: url, ARCHON_DATABASE_PASSWORD_FILE: "/x" });
  assert.throws(() => testSettings(env("postgres://archon@127.0.0.1:4132/archon")), /only a database whose name ends in _test/);
  assert.throws(() => testSettings(env("postgres://archon@127.0.0.1:4132/c1_test_copy")), /ends in _test/);
  assert.throws(() => testSettings(env("postgres://archon:pw@127.0.0.1:4132/c1_test")), /must not contain a password/);
  assert.throws(() => testSettings({ ARCHON_TEST_DATABASE_URL: "postgres://archon@127.0.0.1:4132/c1_test" }), /ARCHON_DATABASE_PASSWORD_FILE/);
  assert.equal(testSettings(env("postgres://archon@127.0.0.1:4132/c1_test")).database, "c1_test");
});

for (const contract of storeContract) {
  test(`store contract (Postgres store): ${contract.name}`, async () => {
    await fresh();
    const { store: s, logs } = await store();
    await contract.run(s);
    const saved = await s.loadAll();
    await s.close();
    const { store: reopened } = await store();
    assert.deepEqual(await reopened.loadAll(), saved, "reopening loads the same");
    assert.deepEqual(logs.filter((l) => !/^database schema /.test(l)), []);
  });
}

test("migrations run in order once, are recorded, and a reopen applies nothing again (A-15)", async () => {
  await fresh();
  const { logs: first } = await store();
  assert.deepEqual(first, ["database schema migrated to version 3 (applied 001, 002, 003)"]);
  const { logs: second } = await store();
  assert.deepEqual(second, []);
  const rows = await db.query<{ version: number; name: string }>("SELECT version, name FROM schema_migrations ORDER BY version");
  assert.deepEqual(rows, [
    { version: 1, name: "001-initial.sql" },
    { version: 2, name: "002-identity.sql" },
    { version: 3, name: "003-repositories.sql" },
  ]);
  const tables = await db.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  assert.deepEqual(tables.map((r) => r.t), ["browser_sessions", "messages", "schema_migrations", "sessions", "users"]);
});

test("upgrading a v0.3 database applies 002 once: the owner becomes every session's author and v0.3's tokens are dropped (A-15, C-08)", async () => {
  await fresh();
  const v03 = join(await tempDir(), "migrations");
  await mkdir(v03);
  await copyFile(new URL("001-initial.sql", MIGRATIONS), join(v03, "001-initial.sql"));
  const { store: old, logs } = await store({ migrationsDir: v03 });
  assert.deepEqual(logs, ["database schema migrated to version 1 (applied 001)"]);
  await old.close();
  const ids = ["aaaaaaaa-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000002"];
  for (const id of ids) {
    await db.query("INSERT INTO sessions (id, title, state, created_at, updated_at) VALUES ($1, 'v0.3', 'idle', now(), now())", [id]);
    await db.query("INSERT INTO messages (session_id, seq, role, text) VALUES ($1, 0, 'user', 'kept')", [id]);
  }
  await db.query("INSERT INTO access_tokens (hash, expires_at) VALUES ($1, now() + interval '1 day')", ["0".repeat(64)]);

  const { store: upgraded, logs: upgrade } = await store();
  assert.deepEqual(upgrade, ["database schema migrated to version 3 (applied 002, 003)"]);
  const loaded = await upgraded.loadAll();
  assert.deepEqual(loaded.map((s) => [s.id, s.authorId, s.messages]).sort(), ids.map((id) => [id, OWNER_ID, [{ role: "user", text: "kept" }]]));
  assert.deepEqual(await db.query("SELECT 1 FROM sessions WHERE author_github_id IS DISTINCT FROM $1", [OWNER_ID]), [], "none without the owner as author");
  assert.deepEqual(await db.query("SELECT 1 FROM pg_tables WHERE tablename = 'access_tokens'"), [], "v0.3 tokens are gone");
  assert.deepEqual(await upgraded.loadUsers(), []);
  assert.deepEqual(await upgraded.loadBrowserSessions(), []);
  const { logs: again } = await store();
  assert.deepEqual(again, [], "applied once");
});

test("numbered migration files apply in order, each once; a changed applied file stops opening (A-15)", async () => {
  await fresh();
  const dir = join(await tempDir(), "migrations");
  await mkdir(dir);
  await writeFile(join(dir, "002-fill.sql"), "INSERT INTO probe (n) SELECT max(n) + 1 FROM probe;\n");
  await writeFile(join(dir, "001-probe.sql"), "CREATE TABLE probe (n integer NOT NULL);\r\nINSERT INTO probe VALUES (1);\r\n");
  const { logs } = await store({ migrationsDir: dir });
  assert.deepEqual(logs, ["database schema migrated to version 2 (applied 001, 002)"]);
  await writeFile(join(dir, "003-more.sql"), "INSERT INTO probe (n) SELECT max(n) + 1 FROM probe;");
  const { logs: next } = await store({ migrationsDir: dir });
  assert.deepEqual(next, ["database schema migrated to version 3 (applied 003)"]);
  await store({ migrationsDir: dir });
  assert.deepEqual((await db.query<{ n: number }>("SELECT n FROM probe ORDER BY n")).map((r) => r.n), [1, 2, 3]);
  // Line endings do not count as a change (Windows and Ubuntu checkouts differ).
  await writeFile(join(dir, "001-probe.sql"), "CREATE TABLE probe (n integer NOT NULL);\nINSERT INTO probe VALUES (1);\n");
  await store({ migrationsDir: dir });
  await writeFile(join(dir, "001-probe.sql"), "CREATE TABLE probe (n bigint NOT NULL);\nINSERT INTO probe VALUES (1);\n");
  const message = await refusal(store({ migrationsDir: dir }));
  assert.match(message, /migration 001-probe\.sql was changed after it was applied/);
});

test("two stores opening a fresh database at once share one migration history (A-15)", async () => {
  await fresh();
  const [a, b] = await Promise.all([store(), store()]);
  assert.deepEqual([...a.logs, ...b.logs], ["database schema migrated to version 3 (applied 001, 002, 003)"]);
  assert.deepEqual(await db.query("SELECT version FROM schema_migrations ORDER BY version"), [{ version: 1 }, { version: 2 }, { version: 3 }]);
  await a.store.save(storedSession());
  assert.deepEqual(await b.store.loadAll(), [storedSession()]);
});

test("upgrading a populated v0.4 database applies 003 once while two stores open at once; old sessions stay chat-only (A-15, C-08)", async () => {
  await fresh();
  const v04 = join(await tempDir(), "migrations");
  await mkdir(v04);
  for (const name of ["001-initial.sql", "002-identity.sql"]) await copyFile(new URL(name, MIGRATIONS), join(v04, name));
  const { store: old, logs } = await store({ migrationsDir: v04 });
  assert.deepEqual(logs, ["database schema migrated to version 2 (applied 001, 002)"]);
  await old.close();
  const id = "aaaaaaaa-0000-4000-8000-000000000004";
  await db.query(
    "INSERT INTO sessions (id, title, state, partial_text, created_at, updated_at, author_github_id) VALUES ($1, 'v0.4', 'running', 'part', now(), now(), $2)",
    [id, OWNER_ID],
  );
  await db.query("INSERT INTO messages (session_id, seq, role, text, notice_kind) VALUES ($1, 0, 'user', 'kept', NULL), ($1, 1, 'notice', 'n', 'restart')", [id]);

  const [a, b] = await Promise.all([store(), store()]);
  assert.deepEqual([...a.logs, ...b.logs], ["database schema migrated to version 3 (applied 003)"], "applied once");
  assert.deepEqual(await db.query("SELECT version FROM schema_migrations ORDER BY version"), [{ version: 1 }, { version: 2 }, { version: 3 }]);
  const [loaded] = await a.store.loadAll();
  assert.deepEqual(loaded?.messages, [{ role: "user", text: "kept" }, { role: "notice", text: "n", kind: "restart" }]);
  assert.equal(loaded?.partial, "part");
  assert.ok(loaded && !("repository" in loaded) && !("branch" in loaded) && !("worktree" in loaded) && !("pendingTool" in loaded), "chat-only");
  const bound = repositorySession();
  await b.store.save(bound);
  assert.deepEqual((await a.store.loadAll()).find((s) => s.id === bound.id), bound);
});

test("the database itself refuses inconsistent repository and tool rows (C-08)", async () => {
  await fresh();
  const { store: s } = await store();
  await s.save(repositorySession());
  const sid = repositorySession().id;
  const session = (columns: string, values: string) =>
    db.query(
      `INSERT INTO sessions (id, title, state, created_at, updated_at, author_github_id, ${columns}) VALUES (gen_random_uuid(), 't', 'idle', now(), now(), 1, ${values})`,
    );
  const message = (columns: string, values: string, params: unknown[] = []) =>
    db.query(`INSERT INTO messages (session_id, seq, role, text, ${columns}) VALUES ('${sid}', 99, ${values})`, params);
  const refused = [
    () => session("repository", "'o/n'"),
    () => session("branch", "'archon/x'"),
    () => session("worktree", "'/w'"),
    () => session("repository, branch, pending_tool_name, pending_tool_summary", "'o/n', 'archon/x', 'run_command', 's'"),
    () => db.query(
      `INSERT INTO sessions (id, title, state, created_at, updated_at, author_github_id, repository, branch, pending_tool_name)
       VALUES (gen_random_uuid(), 't', 'running', now(), now(), 1, 'o/n', 'archon/x', 'run_command')`,
    ),
    () => session("repository, branch", "'', 'archon/x'"),
    () => message("notice_kind", "'system', 'x', NULL"),
    () => message("tool_name, tool_summary", "'tool', 'x', 'read_file', 'a'"),
    () => message("tool_name, tool_summary, tool_status", "'tool', 'x', 'read_file', 'a', 'done'"),
    () => message("tool_name, tool_summary, tool_status", "'user', 'x', 'read_file', 'a', 'ok'"),
    () => message("tool_status", "'assistant', 'x', 'ok'"),
    () => message("tool_name, tool_summary, tool_status, notice_kind", "'tool', 'x', 'read_file', 'a', 'ok', 'restart'"),
    () => message("tool_name, tool_summary, tool_status", "'tool', $1, 'read_file', 'a', 'ok'", [`${"x".repeat(4095)}é`]),
  ];
  for (const [index, attempt] of refused.entries()) {
    await assert.rejects(attempt(), (error: unknown) => Reflect.get(error as object, "code") === "23514", `case ${index}`);
  }
  await message("tool_name, tool_summary, tool_status", "'tool', $1, 'read_file', 'a', 'interrupted'", ["x".repeat(4096)]);
  await db.query("DELETE FROM messages WHERE seq = 99");
  assert.deepEqual(await s.loadAll(), [repositorySession()], "the saved record is unchanged");
});

test("the C-09 import takes chat-only sessions only; a repository session or tool entry imports nothing (C-09, A-17)", async () => {
  await fresh();
  const { store: s } = await store();
  const chat = storedSession();
  await assert.rejects(s.importSessions([chat, repositorySession()]), (error: unknown) => error instanceof StoreError && error.code === "ENOTCHAT");
  const tooled = storedSession({ id: "0f000000-0000-4000-8000-000000000000", messages: [{ role: "tool", text: "", toolName: "read_file", summary: "a", status: "ok" }] });
  await assert.rejects(s.importSessions([tooled]), { code: "ENOTCHAT" });
  assert.deepEqual(await s.loadAll(), [], "nothing was imported");
  assert.deepEqual(await s.importSessions([chat]), { sessions: 1, messages: 2 });
  assert.deepEqual(await s.loadAll(), [chat]);
});
test("a schema newer than the code stops opening with one line and leaves no connection (A-15)", async () => {
  await fresh();
  const { store: s } = await store();
  await s.close();
  await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (4, '004-future.sql', 'x')");
  const before = await db.storeConnections();
  assert.equal(before, 0);
  const message = await refusal(store());
  assert.match(message, /^the database schema is at version 4, newer than this release knows \(3\)\. Deploy a newer release\.$/);
  assert.equal(await db.storeConnections(), before, "the refused store closed its connections");
});

test("opening refuses a password in the URL, a wrong password and an unreachable database, without disclosing secrets (A-05, A-16)", async () => {
  await fresh();
  const { settings } = db;
  const withPassword = `postgres://${settings.user}:hunter2-secret@127.0.0.1:4198/${settings.database}`;
  const inUrl = await refusal(store({ url: withPassword }));
  assert.match(inUrl, /^ARCHON_DATABASE_URL must not contain a password/);
  assert.doesNotMatch(inUrl, /hunter2/);

  const wrongFile = join(await tempDir(), "wrong-password");
  await writeFile(wrongFile, "not-the-password-x9\n", { mode: 0o600 });
  const wrong = await refusal(store({ passwordFile: wrongFile }));
  assert.match(wrong, /\(28P01\)/);
  assert.doesNotMatch(wrong, /not-the-password/);

  const down = await refusal(store({ url: `postgres://${settings.user}@127.0.0.1:4198/${settings.database}` }));
  assert.equal(down, "could not reach the database at 127.0.0.1:4198 (ECONNREFUSED). Run npm run remote -- db up.");

  const missing = await refusal(store({ passwordFile: join(await tempDir(), "absent") }));
  assert.match(missing, /^could not read the database password file .+absent \(ENOENT\)\.$/);
});

test("history keeps its order and notice kinds; partial text and SDK IDs round-trip (C-05)", async () => {
  await fresh();
  const { store: s } = await store();
  const record = storedSession({
    state: "running",
    partial: "partial ⏳",
    messages: [
      { role: "user", text: "one" },
      { role: "notice", text: "The server restarted.", kind: "restart" },
      { role: "notice", text: "older notice" },
      ...Array.from({ length: 300 }, (_, i) => ({ role: "assistant" as const, text: `reply ${i}` })),
    ],
  });
  await s.save(record);
  const [loaded] = await s.loadAll();
  assert.deepEqual(loaded, record);
  const rows = await db.query<{ n: number; first: number; last: number }>(
    "SELECT count(*)::int AS n, min(seq) AS first, max(seq) AS last FROM messages",
  );
  assert.deepEqual(rows, [{ n: 303, first: 0, last: 302 }]);
});

test("identity rows hold only the sealed grant and the cookie's hash; expired browser sessions do not load (A-22, C-05)", async () => {
  await fresh();
  const { store: s } = await store();
  const key = randomBytes(32);
  const token = "gho_FAKE_identity_row_token_0001";
  const expiresAt = Date.parse("2026-12-20T18:00:00.000Z");
  const sealed = sealGrant(key, OWNER_ID, { token, expiresAt });
  await s.saveUser({ githubId: OWNER_ID, login: "owner-octo", avatarUrl: "", sealedToken: sealed, updatedAt: "2026-12-20T10:00:00.000Z" });
  const cookie = "C".repeat(43);
  const hash = createHash("sha256").update(cookie).digest("hex");
  const now = Date.now();
  await s.addBrowserSession({ hash, githubId: OWNER_ID, expiresAt: now + 60_000 });
  await s.addBrowserSession({ hash: "e".repeat(64), githubId: OWNER_ID, expiresAt: now - 1000 });

  const users = await db.query<{ github_id: string; sealed_token: string }>("SELECT github_id::text, sealed_token FROM users");
  assert.deepEqual(users.map((u) => u.github_id), [String(OWNER_ID)]);
  const raw = JSON.stringify(await db.query("SELECT * FROM users"));
  assert.ok(!raw.includes(token) && !raw.includes(token.slice(4, 20)), "no plaintext token in the row");
  assert.ok(!raw.includes(String(expiresAt)) && !raw.includes("2026-12-20T18"), "no readable expiry in the row (A-29)");
  assert.deepEqual(openGrant(key, OWNER_ID, users[0]?.sealed_token ?? ""), { token, expiresAt }, "the row opens only with the key");
  assert.equal(openGrant(randomBytes(32), OWNER_ID, users[0]?.sealed_token ?? ""), undefined);
  const sessions = JSON.stringify(await db.query("SELECT * FROM browser_sessions"));
  assert.ok(!sessions.includes(cookie), "no cookie value in the rows");
  assert.deepEqual(await s.loadBrowserSessions(), [{ hash, githubId: OWNER_ID, expiresAt: now + 60_000 }], "the expired one does not load");
});

test("a save that fails part-way leaves the old record whole and its error carries only a code (A-10, A-05)", async () => {
  await fresh();
  const { store: s } = await store();
  const old = storedSession();
  await s.save(old);
  const broken = storedSession({
    title: "new title",
    state: "running",
    messages: [...old.messages, { role: "user", text: "fine" }, { role: "user", text: "secret-ish text \u0000 here" }],
  });
  const error = await s.save(broken).then(
    () => assert.fail("the save should fail"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof StoreError, String(error));
  assert.match(error.code, /^[0-9A-Z]{5}$/);
  assert.equal(error.message, `storage error ${error.code}`);
  assert.deepEqual(await s.loadAll(), [old], "neither the new title nor any new message was kept");
  const fixed = storedSession({ ...broken, messages: [...old.messages, { role: "user", text: "fine" }] });
  await s.save(fixed);
  assert.deepEqual(await s.loadAll(), [fixed]);
});

test("a dropped idle connection logs only its code, and the next save reconnects (A-18, C-08)", async () => {
  await fresh();
  const { store: s, logs } = await store();
  logs.length = 0;
  await s.loadAll();
  assert.ok((await db.terminateStoreConnections()) >= 1, "an idle store connection was ended");
  const deadline = Date.now() + 5000;
  while (logs.length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
  assert.ok(logs.length >= 1, "the loss was logged");
  for (const line of logs) assert.match(line, /^database connection lost \([0-9A-Z_]+\)$/);
  const record = storedSession({ title: "after the drop" });
  await s.save(record);
  assert.deepEqual(await s.loadAll(), [record]);
});

test("at most 5 connections serve many concurrent saves; close ends them and later calls reject (C-08)", async () => {
  await fresh();
  const { store: s } = await store();
  const ids = Array.from({ length: 20 }, (_, i) => `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`);
  let peak = 0;
  const saving = Promise.all(ids.map((id) => s.save(storedSession({ id }))));
  while (true) {
    peak = Math.max(peak, await db.storeConnections());
    const done = await Promise.race([saving.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 5))]);
    if (done) break;
  }
  assert.ok(peak <= 5, `peak ${peak}`);
  assert.equal((await s.loadAll()).length, 20);
  await s.close();
  await s.close();
  // A backend leaves pg_stat_activity shortly after its client disconnects.
  const deadline = Date.now() + 2000;
  while ((await db.storeConnections()) > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.equal(await db.storeConnections(), 0);
  await assert.rejects(s.save(storedSession()), StoreError);
});
