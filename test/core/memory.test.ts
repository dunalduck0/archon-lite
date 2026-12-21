import assert from "node:assert/strict";
import test from "node:test";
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
