import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Pool } from "pg";
import {
  DuplicateMemoryRequestConflictError,
  InvalidMemoryInputError,
  MemoryNotFoundError,
  RedactionError,
  createMemoryStore,
} from "../../src/memory/index.ts";
import { createRedactor } from "../../src/redaction/index.ts";
import { createTestMemoryStore } from "../helpers/test-app.ts";
import { createMemoryBackend } from "../helpers/memory-memory-backend.ts";

test("C-05 memory store redacts secrets before storage, supports search/query/read, and applies filters before limit", async () => {
  const memory = createTestMemoryStore();
  assert.equal(memory.storageMode, "memory");
  await memory.migrate();

  // Alice writes an early decision containing a secret
  const alice1 = await memory.write({
    title: "Auth Decision ghp_1234567890abcdef",
    content: "We decided to use PostgreSQL 16 with token=secret_abc_999 for storage.",
    authorId: "1001",
    authorLogin: "alice",
    sourceSessionId: "sess-a",
    sourceRunId: "run-a1",
    requestId: "mem-req-1",
  });
  assert.equal(alice1.deduplicated, false);
  assert.doesNotMatch(alice1.entry.title, /ghp_1234567890/);
  assert.doesNotMatch(alice1.entry.content, /secret_abc_999/);
  assert.match(alice1.entry.title, /\[REDACTED\]/);
  assert.match(alice1.entry.content, /\[REDACTED\]/);

  // Bob writes 5 newer entries so Alice's entry is beyond limit=2 if unfiltered
  for (let i = 0; i < 5; i += 1) {
    await memory.write({
      title: `Bob note ${i}`,
      content: `Unrelated deployment checklist item ${i}`,
      authorId: "1002",
      authorLogin: "bob",
      sourceSessionId: "sess-b",
    });
  }

  // Filters must apply BEFORE limit (no text search required)
  const aliceOnly = await memory.query({ authorId: "1001" }, { limit: 2 });
  assert.equal(aliceOnly.length, 1);
  assert.equal(aliceOnly[0]?.id, alice1.entry.id);
  assert.equal(aliceOnly[0]?.authorLogin, "alice");
  assert.equal(aliceOnly[0]?.sourceSessionId, "sess-a");
  assert.equal(aliceOnly[0]?.sourceRunId, "run-a1");

  // sourceSessionId filter
  const bySession = await memory.query({ sourceSessionId: "sess-a" }, { limit: 1 });
  assert.equal(bySession.length, 1);
  assert.equal(bySession[0]?.id, alice1.entry.id);

  // Search matches both term and substring
  const searchTerm = await memory.search("PostgreSQL", { limit: 5 });
  assert.equal(searchTerm.length, 1);
  assert.equal(searchTerm[0]?.id, alice1.entry.id);

  const searchSub = await memory.search("stgreSQ", { limit: 5 });
  assert.equal(searchSub.length, 1);
  assert.equal(searchSub[0]?.id, alice1.entry.id);

  // Read by ID returns full attribution
  const readBack = await memory.read(alice1.entry.id);
  assert.equal(readBack.id, alice1.entry.id);
  assert.equal(readBack.authorId, "1001");
  assert.equal(readBack.authorLogin, "alice");

  // Query by author matches both numeric ID and case-insensitive GitHub login (with optional @)
  const byLogin = await memory.query({ authorId: "@Alice" });
  assert.ok(byLogin.length >= 1);
  assert.ok(byLogin.every((e) => e.authorId === "1001"));

  await memory.dispose();
});

test("C-05 memory store deduplicates concurrent retries and conflicts on changed raw secret even when redacted text matches", async () => {
  const memory = createTestMemoryStore();
  await memory.migrate();

  const [r1, r2, r3] = await Promise.all([
    memory.write({
      title: "Secret note",
      content: "Use ghp_aaaaaaaaaaaaaaaaaaaa for staging",
      authorId: "1001",
      authorLogin: "alice",
      sourceSessionId: "sess-1",
      sourceRunId: "run-1",
      requestId: "req-dup",
    }),
    memory.write({
      title: "Secret note",
      content: "Use ghp_aaaaaaaaaaaaaaaaaaaa for staging",
      authorId: "1001",
      authorLogin: "alice",
      sourceSessionId: "sess-1",
      sourceRunId: "run-1",
      requestId: "req-dup",
    }),
    memory.write({
      title: "Secret note",
      content: "Use ghp_aaaaaaaaaaaaaaaaaaaa for staging",
      authorId: "1001",
      authorLogin: "alice",
      sourceSessionId: "sess-1",
      sourceRunId: "run-1",
      requestId: "req-dup",
    }),
  ]);

  assert.equal(r1.entry.id, r2.entry.id);
  assert.equal(r2.entry.id, r3.entry.id);
  const nonDedupCount = [r1, r2, r3].filter((r) => !r.deduplicated).length;
  assert.equal(nonDedupCount, 1);

  // Different raw secret that redacts to the exact same "[REDACTED]" text MUST conflict!
  await assert.rejects(
    () =>
      memory.write({
        title: "Secret note",
        content: "Use ghp_bbbbbbbbbbbbbbbbbbbb for staging",
        authorId: "1001",
        authorLogin: "alice",
        sourceSessionId: "sess-1",
        sourceRunId: "run-1",
        requestId: "req-dup",
      }),
    DuplicateMemoryRequestConflictError,
  );

  // Only one entry stored
  const all = await memory.query({}, { limit: 20 });
  assert.equal(all.length, 1);

  await memory.dispose();
});

test("C-05 memory store validates inputs, fails closed on RedactionError, and rejects beforeCommit failure without writing", async () => {
  const failingRedactor = createRedactor({
    transform: () => {
      throw new Error("boom");
    },
  });
  const failingMemory = createMemoryStore({
    redactor: failingRedactor,
    backend: createMemoryBackend(),
  });
  await failingMemory.migrate();

  await assert.rejects(
    () =>
      failingMemory.write({
        title: "T",
        content: "raw_secret_must_not_persist",
        authorId: "1001",
        authorLogin: "alice",
      }),
    RedactionError,
  );
  assert.equal((await failingMemory.query()).length, 0);
  await failingMemory.dispose();

  const memory = createTestMemoryStore();
  await memory.migrate();

  await assert.rejects(() => memory.read("nonexistent-id"), MemoryNotFoundError);
  await assert.rejects(() => memory.read("   "), InvalidMemoryInputError);
  await assert.rejects(() => memory.search("   "), InvalidMemoryInputError);
  await assert.rejects(() => memory.search("ok", { limit: 0 }), InvalidMemoryInputError);
  await assert.rejects(
    () => memory.query({ createdAfter: "not-a-date" }),
    InvalidMemoryInputError,
  );
  await assert.rejects(
    () =>
      memory.write({
        content: "   ",
        authorId: "1001",
        authorLogin: "alice",
      }),
    InvalidMemoryInputError,
  );

  // beforeCommit abort leaves no entry
  await assert.rejects(
    () =>
      memory.write(
        {
          title: "Guarded",
          content: "Should not commit",
          authorId: "1001",
          authorLogin: "alice",
        },
        {
          beforeCommit: () => {
            throw new Error("STALE_GUARD");
          },
        },
      ),
    /STALE_GUARD/,
  );
  assert.equal((await memory.query()).length, 0);

  // Unready PostgreSQL rejects migrate() and never falls back to memory
  const pgMemory = createMemoryStore({
    databaseUrl: "postgres://postgres:postgres@127.0.0.1:1/unready_memory_db",
  });
  assert.equal(pgMemory.storageMode, "postgres");
  await assert.rejects(() => pgMemory.migrate());
  await pgMemory.dispose();

  await memory.dispose();
});

test("C-05 updating shared memory preserves identity/creation and replaces redacted content and attribution", async () => {
  const memory = createTestMemoryStore();
  const original = await memory.write({
    title: "Original",
    content: "Original decision",
    authorId: "1001",
    authorLogin: "alice",
    sourceSessionId: "session-a",
    sourceRunId: "run-a",
    requestId: "create",
  });
  const input = {
    entryId: original.entry.id,
    title: "Updated ghp_aaaaaaaaaaaaaaaaaaaa",
    content: "New decision token=secret_abc_999",
    authorId: "1002",
    authorLogin: "bob",
    sourceSessionId: "session-b",
    sourceRunId: "run-b",
    requestId: "update",
  };
  const updated = await memory.write(input);
  assert.equal(updated.deduplicated, false);
  assert.equal(updated.entry.id, original.entry.id);
  assert.equal(updated.entry.createdAt, original.entry.createdAt);
  assert.ok(updated.entry.updatedAt >= original.entry.updatedAt);
  assert.equal(updated.entry.authorId, "1002");
  assert.equal(updated.entry.authorLogin, "bob");
  assert.equal(updated.entry.sourceSessionId, "session-b");
  assert.equal(updated.entry.sourceRunId, "run-b");
  assert.equal(updated.entry.requestId, "update");
  assert.equal(updated.entry.title, "Updated [REDACTED]");
  assert.match(updated.entry.content, /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(updated), /secret_abc_999|ghp_aaaa/);
  assert.deepEqual(await memory.read(original.entry.id), updated.entry);
  assert.equal((await memory.query()).length, 1);
  assert.equal((await memory.query({ authorId: "1001" })).length, 0);
  assert.equal((await memory.query({ sourceSessionId: "session-b" })).length, 1);
  assert.equal((await memory.search("Original decision")).length, 0);

  // An unattributed update clears old source metadata rather than inheriting it.
  const manual = await memory.write({
    entryId: ` ${original.entry.id} `,
    content: "Manual correction",
    authorId: "1001",
    authorLogin: "alice",
  });
  assert.equal(manual.entry.sourceRunId, undefined);
  assert.equal(manual.entry.sourceSessionId, undefined);
  assert.equal(manual.entry.requestId, undefined);
  assert.equal(manual.entry.title, "");
  await memory.dispose();
});

test("C-05 update retries retain original results after later edits and conflict on changed raw input or target", async () => {
  const memory = createTestMemoryStore();
  const createInput = {
    content: "Initial",
    authorId: "1001",
    authorLogin: "alice",
    sourceRunId: "run-create",
    requestId: "create",
  };
  const original = await memory.write(createInput);
  const input = {
    entryId: original.entry.id,
    content: "Use ghp_aaaaaaaaaaaaaaaaaaaa",
    authorId: "1002",
    authorLogin: "bob",
    sourceSessionId: "session-b",
    sourceRunId: "run-update",
    requestId: "update",
  };
  const results = await Promise.all([memory.write(input), memory.write(input), memory.write(input)]);
  assert.equal(results.filter((result) => !result.deduplicated).length, 1);
  assert.ok(results.every((result) => result.entry.id === original.entry.id));
  const updated = results[0];
  assert.ok(updated);
  for (const change of [
    { content: "Use ghp_bbbbbbbbbbbbbbbbbbbb" },
    { entryId: "another-target" },
    { title: "Changed title" },
    { authorId: "1003" },
    { authorLogin: "renamed-bob" },
    { sourceSessionId: "session-c" },
    { entryId: undefined },
  ]) {
    await assert.rejects(
      () => memory.write({ ...input, ...change }),
      DuplicateMemoryRequestConflictError,
    );
  }
  const newer = await memory.write({ ...input, content: "Later revision", requestId: "later" });
  assert.equal(newer.entry.id, original.entry.id);
  assert.deepEqual(await memory.write(input), { entry: updated.entry, deduplicated: true });
  assert.deepEqual(await memory.write(createInput), { entry: original.entry, deduplicated: true });
  assert.deepEqual(await memory.read(original.entry.id), newer.entry);
  assert.equal((await memory.query()).length, 1);
  await assert.rejects(
    () => memory.write(input, { beforeCommit: () => { throw new Error("STALE_RETRY"); } }),
    /STALE_RETRY/,
  );
  assert.deepEqual(await memory.read(original.entry.id), newer.entry);
  await memory.dispose();
});

test("C-05 missing/invalid update targets fail explicitly without creating entries or consuming requests", async () => {
  const memory = createTestMemoryStore();
  const input = {
    entryId: "missing-entry",
    content: "Correction",
    authorId: "1002",
    authorLogin: "bob",
    sourceRunId: "run-update",
    requestId: "update",
  };
  await assert.rejects(() => memory.write(input), (error: unknown) =>
    error instanceof MemoryNotFoundError && error.entryId === "missing-entry");
  for (const entryId of ["", "   "]) {
    await assert.rejects(() => memory.write({ ...input, entryId }), InvalidMemoryInputError);
  }
  await assert.rejects(
    () => Reflect.apply(memory.write, memory, [{ ...input, entryId: 42 }]),
    InvalidMemoryInputError,
  );
  assert.equal((await memory.query()).length, 0);
  const created = await memory.write({ ...input, entryId: undefined });
  assert.equal(created.deduplicated, false);
  await memory.dispose();
});

interface SqlStep {
  readonly sql: RegExp;
  readonly rows?: readonly unknown[] | (() => readonly unknown[]);
  readonly inspect?: (values: readonly unknown[]) => void;
}

// Scripted pg boundary: verifies transaction ordering/parameters without opening a socket.
function mockMemorySql(t: TestContext, steps: SqlStep[]): () => void {
  let releases = 0;
  t.mock.method(Pool.prototype, "connect", async () => ({
    async query(sql: string, values: readonly unknown[] = []) {
      const step = steps.shift();
      assert.ok(step, `Unexpected SQL: ${sql}`);
      assert.match(sql, step.sql);
      step.inspect?.(values);
      return { rows: typeof step.rows === "function" ? step.rows() : step.rows ?? [] };
    },
    release() { releases += 1; },
  }));
  return () => {
    assert.equal(steps.length, 0, "All expected SQL statements were executed");
    assert.ok(releases > 0, "Transaction connections were released");
  };
}

const pgSnapshot = {
  id: "shared-entry",
  title: "Revised",
  content: "Use [REDACTED]",
  author_id: "1002",
  author_login: "bob",
  source_session_id: "session-b",
  source_run_id: "run-update",
  request_id: "update",
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-21T00:00:00.000Z",
};

test("C-05 PostgreSQL update records an immutable result and replays it without another update", async (t) => {
  let fingerprint: unknown;
  let guarded = false;
  const checkSql = mockMemorySql(t, [
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/, inspect: (values) => {
      assert.deepEqual(values, [JSON.stringify(["run-update", "update"])]);
    } },
    { sql: /SELECT request_fingerprint, entry_snapshot/ },
    { sql: /UPDATE memory_entries/, rows: [pgSnapshot], inspect: (values) => {
      assert.deepEqual(values.slice(0, 8), [
        "shared-entry", "Revised", "Use [REDACTED]", "1002", "bob",
        "session-b", "run-update", "update",
      ]);
      assert.match(String(values[8]), /^[a-f0-9]{64}$/);
      fingerprint = values[8];
      assert.equal(values.length, 10);
    } },
    { sql: /INSERT INTO memory_write_requests/, inspect: (values) => {
      assert.deepEqual(values, ["run-update", "update", fingerprint, JSON.stringify(pgSnapshot)]);
      assert.equal(guarded, false);
    } },
    { sql: /^COMMIT$/, inspect: () => { assert.equal(guarded, true); } },
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/, rows: () => [
      { request_fingerprint: fingerprint, entry_snapshot: pgSnapshot },
    ] },
    { sql: /^COMMIT$/ },
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/, rows: () => [
      { request_fingerprint: fingerprint, entry_snapshot: pgSnapshot },
    ] },
    { sql: /^ROLLBACK$/ },
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/, rows: () => [
      { request_fingerprint: fingerprint, entry_snapshot: pgSnapshot },
    ] },
    { sql: /^ROLLBACK$/ },
  ]);
  const memory = createMemoryStore({ databaseUrl: "postgres://unused/offline" });
  t.after(() => memory.dispose());
  const input = {
    entryId: "shared-entry",
    title: "Revised",
    content: "Use ghp_aaaaaaaaaaaaaaaaaaaa",
    authorId: "1002",
    authorLogin: "bob",
    sourceSessionId: "session-b",
    sourceRunId: "run-update",
    requestId: "update",
  };
  const first = await memory.write(input, { beforeCommit: () => { guarded = true; } });
  assert.equal(first.entry.id, "shared-entry");
  assert.equal(first.entry.createdAt, pgSnapshot.created_at);
  assert.equal(first.entry.authorLogin, "bob");
  assert.deepEqual(await memory.write(input), { entry: first.entry, deduplicated: true });
  await assert.rejects(
    () => memory.write({ ...input, content: "Use ghp_bbbbbbbbbbbbbbbbbbbb" }),
    DuplicateMemoryRequestConflictError,
  );
  await assert.rejects(
    () => memory.write(input, { beforeCommit: () => { throw new Error("STALE_RETRY"); } }),
    /STALE_RETRY/,
  );
  checkSql();
});

test("C-05 PostgreSQL rolls back both update and request result on guard failure, and missing targets reject", async (t) => {
  const checkSql = mockMemorySql(t, [
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/ },
    { sql: /UPDATE memory_entries/, rows: [pgSnapshot] },
    { sql: /INSERT INTO memory_write_requests/ },
    { sql: /^ROLLBACK$/ },
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/ },
    { sql: /UPDATE memory_entries/ },
    { sql: /^ROLLBACK$/ },
  ]);
  const memory = createMemoryStore({ databaseUrl: "postgres://unused/offline" });
  t.after(() => memory.dispose());
  const input = {
    entryId: "shared-entry",
    content: "Correction",
    authorId: "1002",
    authorLogin: "bob",
    sourceRunId: "run-update",
    requestId: "update",
  };
  await assert.rejects(
    () => memory.write(input, { beforeCommit: () => { throw new Error("STALE_UPDATE"); } }),
    /STALE_UPDATE/,
  );
  await assert.rejects(
    () => memory.write({ ...input, entryId: "missing-entry" }),
    (error: unknown) => error instanceof MemoryNotFoundError && error.entryId === "missing-entry",
  );
  checkSql();
});

test("C-05 PostgreSQL migration retains legacy request snapshots and create fingerprints", async (t) => {
  const legacyFingerprint = "06a52d88d634c2d0e1a0c3e2c8be25afc11b181a5255ce677989e444b33e9349";
  const createdRow = { ...pgSnapshot };
  const checkSql = mockMemorySql(t, [
    { sql: /^BEGIN$/ },
    { sql: /CREATE TABLE IF NOT EXISTS memory_entries/ },
    { sql: /CREATE UNIQUE INDEX IF NOT EXISTS memory_entries_run_request_uidx/ },
    { sql: /CREATE TABLE IF NOT EXISTS memory_write_requests/ },
    { sql: /INSERT INTO memory_write_requests[\s\S]*to_jsonb\(memory_entries\)[\s\S]*ON CONFLICT[\s\S]*DO NOTHING/ },
    { sql: /CREATE INDEX IF NOT EXISTS memory_entries_author_created_idx/ },
    { sql: /CREATE INDEX IF NOT EXISTS memory_entries_session_created_idx/ },
    { sql: /CREATE INDEX IF NOT EXISTS memory_entries_fts_idx/ },
    { sql: /^COMMIT$/ },
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/ },
    { sql: /INSERT INTO memory_entries/, rows: [createdRow], inspect: (values) => {
      assert.ok(typeof values[0] === "string");
      assert.match(values[0], /^[a-f0-9-]{36}$/);
      createdRow.id = values[0];
      assert.equal(values[8], legacyFingerprint);
    } },
    { sql: /INSERT INTO memory_write_requests/ },
    { sql: /^COMMIT$/ },
    { sql: /^BEGIN$/ },
    { sql: /pg_advisory_xact_lock/ },
    { sql: /SELECT request_fingerprint, entry_snapshot/, rows: () => [
      { request_fingerprint: legacyFingerprint, entry_snapshot: createdRow },
    ] },
    { sql: /^COMMIT$/ },
  ]);
  const memory = createMemoryStore({ databaseUrl: "postgres://unused/offline" });
  t.after(() => memory.dispose());
  await memory.migrate();
  const input = {
    title: "Revised",
    content: "Use ghp_aaaaaaaaaaaaaaaaaaaa",
    authorId: "1002",
    authorLogin: "bob",
    sourceSessionId: "session-b",
    sourceRunId: "run-update",
    requestId: "update",
  };
  const first = await memory.write(input);
  assert.deepEqual(await memory.write(input), { entry: first.entry, deduplicated: true });
  checkSql();
});

test("C-05 failed update guard or redaction leaves previous entry and retry ledger untouched", async () => {
  const backend = createMemoryBackend();
  const memory = createMemoryStore({ backend });
  const original = await memory.write({ content: "Previous", authorId: "1001", authorLogin: "alice" });
  const input = {
    entryId: original.entry.id,
    content: "Updated",
    authorId: "1002",
    authorLogin: "bob",
    sourceSessionId: "session-b",
    sourceRunId: "run-update",
    requestId: "update",
  };
  await assert.rejects(() => memory.write(input, {
    beforeCommit: async () => {
      assert.deepEqual(await memory.read(original.entry.id), original.entry);
      throw new Error("STALE_UPDATE");
    },
  }), /STALE_UPDATE/);
  assert.deepEqual(await memory.read(original.entry.id), original.entry);
  const failingMemory = createMemoryStore({
    backend,
    redactor: createRedactor({ transform: () => { throw new Error("redaction failed"); } }),
  });
  await assert.rejects(() => failingMemory.write(input), RedactionError);
  assert.deepEqual(await memory.read(original.entry.id), original.entry);
  const retried = await memory.write(input);
  assert.equal(retried.deduplicated, false);
  assert.equal(retried.entry.id, original.entry.id);
  assert.equal((await memory.query()).length, 1);
  await memory.dispose();
});
