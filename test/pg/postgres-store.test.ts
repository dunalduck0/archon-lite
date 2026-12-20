// `npm run test:pg`: the C-08 Postgres store against a real PostgreSQL 17 throwaway database
// (CI's service container or c1_test in c1-pg): the shared C-05 record checks, migrations
// (A-15), tokens, atomic saves (A-10), safe refusals (A-05, A-16) and connection loss (A-18).
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openPostgresStore } from "../../src/store/postgres-store.ts";
import type { PostgresStore } from "../../src/store/postgres-store.ts";
import { StoreError } from "../../src/store/store.ts";
import { testDataDir } from "../support/isolation.ts";
import { storeContract } from "../support/store-contract.ts";
import { storedSession } from "../support/store-records.ts";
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

const hash = (n: number) => n.toString(16).padStart(64, "0");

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
  assert.deepEqual(first, ["database schema migrated to version 1 (applied 001)"]);
  const { logs: second } = await store();
  assert.deepEqual(second, []);
  const rows = await db.query<{ version: number; name: string }>("SELECT version, name FROM schema_migrations ORDER BY version");
  assert.deepEqual(rows, [{ version: 1, name: "001-initial.sql" }]);
  const tables = await db.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  assert.deepEqual(tables.map((r) => r.t), ["access_tokens", "messages", "schema_migrations", "sessions"]);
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
  assert.deepEqual([...a.logs, ...b.logs], ["database schema migrated to version 1 (applied 001)"]);
  assert.deepEqual(await db.query("SELECT version FROM schema_migrations"), [{ version: 1 }]);
  await a.store.save(storedSession());
  assert.deepEqual(await b.store.loadAll(), [storedSession()]);
});

test("a schema newer than the code stops opening with one line and leaves no connection (A-15)", async () => {
  await fresh();
  const { store: s } = await store();
  await s.close();
  await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (2, '002-future.sql', 'x')");
  const before = await db.storeConnections();
  assert.equal(before, 0);
  const message = await refusal(store());
  assert.match(message, /^the database schema is at version 2, newer than this release knows \(1\)\. Deploy a newer release\.$/);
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

test("tokens: only unexpired hashes load; adding drops expired ones; bad entries are refused (C-05)", async () => {
  await fresh();
  const { store: s } = await store();
  const now = Date.now();
  await s.addToken({ hash: hash(2), expiresAt: now + 7_200_000 });
  await s.addToken({ hash: hash(1), expiresAt: now + 3_600_000 });
  await s.addToken({ hash: hash(1), expiresAt: now + 3_600_000 });
  await s.addToken({ hash: hash(3), expiresAt: now - 1000 });
  assert.deepEqual(await s.loadTokens(), [
    { hash: hash(1), expiresAt: now + 3_600_000 },
    { hash: hash(2), expiresAt: now + 7_200_000 },
  ]);
  assert.equal((await db.query("SELECT hash FROM access_tokens")).length, 3, "the expired one waits for the next add");
  await s.addToken({ hash: hash(4), expiresAt: now + 60_000 });
  assert.deepEqual((await db.query<{ hash: string }>("SELECT hash FROM access_tokens ORDER BY hash")).map((r) => r.hash), [hash(1), hash(2), hash(4)]);
  for (const bad of [{ hash: "ABC", expiresAt: now + 1 }, { hash: hash(5), expiresAt: Number.NaN }]) {
    await assert.rejects(s.addToken(bad), TypeError);
  }
  assert.equal((await db.query("SELECT hash FROM access_tokens")).length, 3);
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
