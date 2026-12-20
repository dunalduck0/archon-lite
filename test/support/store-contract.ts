// C-05 record checks shared by the file store (npm test) and the Postgres store (npm run
// test:pg): the same records, saved the way Sessions saves them (messages only appended),
// must load back whole and in order (A-10).
import assert from "node:assert/strict";
import type { SessionStore, StoredSession, TokenStore } from "../../src/store/store.ts";
import { storedSession } from "./store-records.ts";

export interface ContractCase {
  name: string;
  run(store: SessionStore & TokenStore): Promise<void>;
}

const hash = (n: number) => n.toString(16).padStart(64, "0");

const byId = (sessions: StoredSession[]) => [...sessions].sort((a, b) => a.id.localeCompare(b.id));

export const storeContract: ContractCase[] = [
  {
    name: "an empty store loads no sessions",
    async run(store) {
      assert.deepEqual(await store.loadAll(), []);
    },
  },
  {
    name: "appended saves load back as the last whole record, history in order",
    async run(store) {
      const first = storedSession();
      await store.save(first);
      assert.deepEqual(await store.loadAll(), [first]);
      const running = storedSession({
        state: "running",
        partial: "so far <b>",
        messages: [...first.messages, { role: "user", text: "next ✓ \u{1F600}" }],
        lastActivity: "2026-12-20T10:00:05.123Z",
      });
      await store.save(running);
      assert.deepEqual(await store.loadAll(), [running]);
      const done = storedSession({
        title: "Renamed",
        state: "failed",
        partial: null,
        sdkSessionId: "00000000-0000-4000-8000-000000000002",
        messages: [...running.messages, { role: "assistant", text: "so far <b>" }, { role: "notice", text: "Copilot could not reply." }],
        lastActivity: "2026-12-20T10:01:00.000Z",
      });
      await store.save(done);
      await store.save(done);
      assert.deepEqual(await store.loadAll(), [done], "an unchanged save changes nothing");
    },
  },
  {
    name: "sessions are independent and each loads whole",
    async run(store) {
      const a = storedSession({ id: "0a000000-0000-4000-8000-000000000000", sdkSessionId: null, messages: [] });
      const b = storedSession({ id: "0b000000-0000-4000-8000-000000000000", title: "B", lastActivity: "2026-12-21T00:00:00.000Z" });
      const long = storedSession({
        id: "0c000000-0000-4000-8000-000000000000",
        messages: Array.from({ length: 120 }, (_, i) => ({ role: i % 2 === 0 ? ("user" as const) : ("assistant" as const), text: `m${i}\n` })),
      });
      for (const s of [a, b, long]) await store.save(s);
      assert.deepEqual(byId(await store.loadAll()), [a, b, long]);
    },
  },
  {
    name: "save refuses IDs that are not session IDs and saves nothing",
    async run(store) {
      for (const id of ["../escape", "x", "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE"]) {
        await assert.rejects(store.save(storedSession({ id })), /not a session ID/, id);
      }
      assert.deepEqual(await store.loadAll(), []);
    },
  },
  {
    name: "notices keep their kind (restart, resume or a failure category); v0.2 notices without one stay as they are",
    async run(store) {
      const record = storedSession({
        state: "failed",
        messages: [
          { role: "user", text: "q" },
          { role: "notice", text: "older notice without a kind" },
          { role: "notice", text: "The server restarted during this reply. Send again.", kind: "restart" },
          { role: "notice", text: "Earlier context was not available.", kind: "resume" },
          { role: "notice", text: "Copilot could not be reached.", kind: "network" },
        ],
      });
      await store.save(record);
      assert.deepEqual(await store.loadAll(), [record]);
    },
  },
  {
    name: "tokens: only unexpired hashes load, in expiry order; adding drops expired ones and ignores a repeat",
    async run(store) {
      assert.deepEqual(await store.loadTokens(), []);
      const now = Date.now();
      await store.addToken({ hash: hash(2), expiresAt: now + 7_200_000 });
      await store.addToken({ hash: hash(1), expiresAt: now + 3_600_000 });
      await store.addToken({ hash: hash(1), expiresAt: now + 3_600_000 });
      await store.addToken({ hash: hash(3), expiresAt: now - 1000 });
      const live = [
        { hash: hash(1), expiresAt: now + 3_600_000 },
        { hash: hash(2), expiresAt: now + 7_200_000 },
      ];
      assert.deepEqual(await store.loadTokens(), live);
      for (const bad of [{ hash: "ABC", expiresAt: now + 1 }, { hash: hash(5), expiresAt: Number.NaN }]) {
        await assert.rejects(store.addToken(bad), TypeError);
      }
      assert.deepEqual(await store.loadTokens(), live);
    },
  },
];
