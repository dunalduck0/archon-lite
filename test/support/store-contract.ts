// C-05 record checks shared by the file store (npm test) and the Postgres store (npm run
// test:pg): the same records, saved the way Sessions saves them (messages only appended),
// must load back whole and in order (A-10).
import assert from "node:assert/strict";
import { TOOL_TEXT_BYTES } from "../../src/store/store.ts";
import type { IdentityStore, SessionStore, StoredSession, StoredUser } from "../../src/store/store.ts";
import { OWNER_ID, repositorySession, storedSession } from "./store-records.ts";

export interface ContractCase {
  name: string;
  run(store: SessionStore & IdentityStore): Promise<void>;
}

/** A user record as Identity saves it (the sealed token is opaque to the store). */
export function storedUser(overrides: Partial<StoredUser> = {}): StoredUser {
  return {
    githubId: OWNER_ID,
    login: "owner-octo",
    avatarUrl: "https://avatars.githubusercontent.com/u/4242?v=4",
    sealedToken: "v1:AAAAAAAAAAAAAAAA:Y2lwaGVy:BBBBBBBBBBBBBBBBBBBBBB",
    updatedAt: "2026-12-20T10:00:00.000Z",
    ...overrides,
  };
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
      const other = storedSession({ id: "0d000000-0000-4000-8000-000000000000", authorId: 9_007_199_254_740_991 });
      for (const s of [a, b, long, other]) await store.save(s);
      assert.deepEqual(byId(await store.loadAll()), [a, b, long, other], "each keeps its author");
    },
  },
  {
    name: "save refuses IDs that are not session IDs and saves nothing",
    async run(store) {
      for (const id of ["../escape", "x", "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE"]) {
        await assert.rejects(store.save(storedSession({ id })), /not a session ID/, id);
      }
      for (const authorId of [0, -1, 1.5, Number.NaN]) {
        await assert.rejects(store.save(storedSession({ authorId })), TypeError, `author ${authorId}`);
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
    name: "users: saved by GitHub ID, a repeat replaces the copy; malformed records are refused",
    async run(store) {
      assert.deepEqual(await store.loadUsers(), []);
      const owner = storedUser();
      const other = storedUser({ githubId: 7, login: "x<y>", avatarUrl: "" });
      await store.saveUser(owner);
      await store.saveUser(other);
      const renamed = storedUser({ login: "renamed", sealedToken: "v1:CCCCCCCCCCCCCCCC:bmV3:DDDDDDDDDDDDDDDDDDDDDD", updatedAt: "2026-12-21T00:00:00.000Z" });
      await store.saveUser(renamed);
      assert.deepEqual(await store.loadUsers(), [other, renamed]);
      for (const bad of [storedUser({ githubId: 0 }), storedUser({ githubId: 2.5 }), storedUser({ updatedAt: "not a time" })]) {
        await assert.rejects(store.saveUser(bad), TypeError);
      }
      assert.deepEqual(await store.loadUsers(), [other, renamed]);
    },
  },
  {
    name: "browser sessions: only unexpired ones load, in expiry order; adding drops expired ones and replaces a repeat; delete removes one",
    async run(store) {
      assert.deepEqual(await store.loadBrowserSessions(), []);
      await store.saveUser(storedUser());
      const now = Date.now();
      await store.addBrowserSession({ hash: hash(2), githubId: OWNER_ID, expiresAt: now + 7_200_000 });
      await store.addBrowserSession({ hash: hash(1), githubId: OWNER_ID, expiresAt: now + 3_600_000 });
      await store.addBrowserSession({ hash: hash(1), githubId: OWNER_ID, expiresAt: now + 3_600_000 });
      await store.addBrowserSession({ hash: hash(3), githubId: OWNER_ID, expiresAt: now - 1000 });
      const live = [
        { hash: hash(1), githubId: OWNER_ID, expiresAt: now + 3_600_000 },
        { hash: hash(2), githubId: OWNER_ID, expiresAt: now + 7_200_000 },
      ];
      assert.deepEqual(await store.loadBrowserSessions(), live);
      for (const bad of [
        { hash: "ABC", githubId: OWNER_ID, expiresAt: now + 1 },
        { hash: hash(5), githubId: OWNER_ID, expiresAt: Number.NaN },
        { hash: hash(6), githubId: 0, expiresAt: now + 1 },
      ]) {
        await assert.rejects(store.addBrowserSession(bad), TypeError);
      }
      assert.deepEqual(await store.loadBrowserSessions(), live);
      await store.deleteBrowserSession(hash(1));
      await store.deleteBrowserSession(hash(9));
      assert.deepEqual(await store.loadBrowserSessions(), [live[1]]);
    },
  },
  {
    name: "repository sessions keep repository, branch and worktree; tool entries keep name, summary, status and up to 4 KB of text, appended in order (C-05)",
    async run(store) {
      const chat = storedSession({ id: "0e000000-0000-4000-8000-000000000000" });
      const { worktree: _none, ...bound } = repositorySession();
      await store.save(chat);
      await store.save(bound);
      assert.deepEqual(byId(await store.loadAll()), byId([chat, bound]), "chat-only stays without repository fields");
      const running = repositorySession({
        state: "running",
        partial: "working",
        pendingTool: { toolName: "run_command", summary: "node --test" },
        messages: [...bound.messages, { role: "user", text: "again" }],
      });
      await store.save(running);
      assert.deepEqual(byId(await store.loadAll()), byId([chat, running]), "the worktree and the call in progress are kept");
      const full = "é".repeat(TOOL_TEXT_BYTES / 2);
      const finished = repositorySession({
        messages: [
          ...running.messages,
          { role: "tool", text: full, toolName: "run_command", summary: "node --test", status: "ok" },
          { role: "tool", text: "", toolName: "git_commit", summary: "m", status: "interrupted" },
          { role: "assistant", text: "all green" },
        ],
      });
      await store.save(finished);
      await store.save(finished);
      assert.deepEqual(byId(await store.loadAll()), byId([chat, finished]), "the pending call is gone once it finished; nothing is duplicated");
    },
  },
  {
    name: "inconsistent records are refused before anything is saved (C-05, C-08)",
    async run(store) {
      const base = repositorySession();
      await store.save(base);
      const tool = { role: "tool" as const, text: "x", toolName: "read_file", summary: "a", status: "ok" as const };
      const bad: StoredSession[] = [
        repositorySession({ branch: undefined }),
        storedSession({ branch: "archon/aaaaaaaa" }),
        storedSession({ worktree: "/w" }),
        repositorySession({ repository: "" }),
        repositorySession({ pendingTool: { toolName: "run_command", summary: "x" } }),
        storedSession({ state: "running", partial: "", pendingTool: { toolName: "run_command", summary: "x" } }),
        repositorySession({ state: "running", partial: "", pendingTool: { toolName: "", summary: "x" } }),
        repositorySession({ messages: [...base.messages, { role: "user", text: "u", toolName: "read_file" }] }),
        repositorySession({ messages: [...base.messages, { ...tool, status: undefined }] }),
        repositorySession({ messages: [...base.messages, { ...tool, status: "done" as never }] }),
        repositorySession({ messages: [...base.messages, { ...tool, toolName: "" }] }),
        repositorySession({ messages: [...base.messages, { ...tool, summary: undefined }] }),
        repositorySession({ messages: [...base.messages, { ...tool, kind: "restart" }] }),
        repositorySession({ messages: [...base.messages, { ...tool, text: "x".repeat(TOOL_TEXT_BYTES + 1) }] }),
        repositorySession({ messages: [...base.messages, { ...tool, text: `${"x".repeat(TOOL_TEXT_BYTES - 1)}é` }] }),
      ];
      for (const [index, record] of bad.entries()) {
        await assert.rejects(store.save(record), TypeError, `case ${index}`);
      }
      assert.deepEqual(await store.loadAll(), [base], "the saved record is unchanged");
    },
  },
];
