// C-05 record checks shared by the file store (npm test) and the Postgres store (npm run
// test:pg): the same records, saved the way Sessions saves them (messages only appended),
// must load back whole and in order (A-10).
import assert from "node:assert/strict";
import { DUPLICATE_REQUEST, RUNS_CHANGED, StoreError, TOOL_TEXT_BYTES } from "../../src/store/store.ts";
import type { IdentityStore, SessionStore, StoredRun, StoredSession, StoredUser } from "../../src/store/store.ts";
import { OWNER_ID, repositorySession, storedRun, storedSession } from "./store-records.ts";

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
  {
    name: "runs in every state load back whole with their optional fields, run IDs, questions, answers and event sequence (C-05)",
    async run(store) {
      const repo = repositorySession().repository;
      const runs = [
        storedRun(0, { repository: repo, outcome: "network" }),
        storedRun(1, { repository: repo, state: "blocked", outcome: undefined, blockedReason: "context-lost", recoveries: 1 }),
        storedRun(2, { repository: repo, state: "blocked", outcome: undefined, blockedReason: "no-progress", recoveries: 3, epoch: 4 }),
        storedRun(3, { repository: repo, state: "stopped", outcome: undefined, question: "Cancelled one?" }),
        storedRun(5, { repository: repo, state: "waiting", outcome: undefined, endedAt: undefined, question: "Which <b>file</b>?" }),
        storedRun(7, { repository: repo, state: "running", outcome: undefined, endedAt: undefined, epoch: 2_147_483_647, prompt: "" }),
        storedRun(9, { repository: repo, state: "queued", outcome: undefined, startedAt: undefined, endedAt: undefined, epoch: 0 }),
      ];
      const base = repositorySession();
      const record = repositorySession({
        state: "running",
        partial: "so far",
        pendingTool: { toolName: "run_command", summary: "npm test" },
        runs,
        eventSeq: 41,
        messages: [
          ...base.messages,
          { role: "user", text: "next", runId: runs[4]!.id },
          { role: "question", text: "Which <b>file</b>?", runId: runs[4]!.id },
          { role: "answer", text: "src/a.ts", runId: runs[3]!.id },
          { role: "notice", text: "Stopped by the author.", kind: "stopped", runId: runs[3]!.id },
          { role: "tool", text: "ok", toolName: "read_file", summary: "a", status: "ok", runId: runs[5]!.id },
        ],
      });
      const chat = storedSession({ id: "0f100000-0000-4000-8000-000000000000", state: "failed", runs: [storedRun(20, { state: "finished", outcome: "signin-needed" })], eventSeq: 1 });
      await store.save(record);
      await store.save(chat);
      assert.deepEqual(byId(await store.loadAll()), byId([record, chat]));
      const next = repositorySession({
        ...record,
        state: "idle",
        partial: null,
        pendingTool: undefined,
        runs: runs.map((run) => (run.state === "running" ? { ...run, state: "finished", outcome: "done", endedAt: "2026-12-20T10:05:00.000Z" } : run)),
        eventSeq: 42,
        messages: [...record.messages, { role: "assistant", text: "done", runId: runs[5]!.id }],
      });
      delete next.pendingTool;
      assert.equal(await store.save(next), "saved");
      assert.deepEqual(byId(await store.loadAll()), byId([next, chat]), "states, times and the event sequence change; nothing else");
    },
  },
  {
    name: "inconsistent runs and fences are refused before anything is saved (C-05, C-08)",
    async run(store) {
      const run = storedRun(1);
      const base = storedSession({ runs: [run], messages: [{ role: "user", text: "q", runId: run.id }] });
      await store.save(base);
      const withRun = (overrides: Partial<StoredRun>) => storedSession({ runs: [{ ...run, ...overrides }] });
      const bad: StoredSession[] = [
        withRun({ repository: "c1-fixture/demo" }),
        repositorySession({ runs: [run] }),
        withRun({ id: "00000000-0000-4000-8000-00000000000A" }),
        withRun({ id: "not-a-uuid" }),
        withRun({ seq: -1 }),
        withRun({ seq: 1.5 }),
        storedSession({ runs: [storedRun(2), storedRun(1)] }),
        storedSession({ runs: [storedRun(1), { ...storedRun(2), seq: 1 }] }),
        storedSession({ runs: [run, { ...storedRun(2), id: run.id }] }),
        storedSession({ runs: [run, { ...storedRun(2), requestId: run.requestId }] }),
        withRun({ authorId: 0 }),
        withRun({ requestId: "" }),
        withRun({ requestId: "with space" }),
        withRun({ contentHash: "ABC" }),
        withRun({ state: "paused" as never }),
        withRun({ epoch: -1 }),
        withRun({ epoch: 0.5 }),
        withRun({ epoch: 2_147_483_648 }),
        withRun({ recoveries: -1 }),
        withRun({ outcome: undefined }),
        withRun({ outcome: "Done!" }),
        withRun({ state: "stopped" }),
        withRun({ state: "blocked", outcome: undefined }),
        withRun({ state: "blocked", outcome: undefined, blockedReason: "tired" as never }),
        withRun({ state: "stopped", outcome: undefined, blockedReason: "no-progress" }),
        withRun({ state: "waiting", outcome: undefined }),
        withRun({ createdAt: "yesterday" }),
        withRun({ createdAt: "2026-12-20T10:00:00Z" }),
        withRun({ endedAt: "later" }),
        storedSession({ runs: [run], state: "failed" }),
        storedSession({ runs: [{ ...run, state: "running", outcome: undefined }], state: "idle" }),
        storedSession({ runs: [run], eventSeq: -1 }),
        storedSession({ messages: [{ role: "user", text: "q", runId: run.id }] }),
        storedSession({ runs: [run], messages: [{ role: "question", text: "q?" }] }),
        storedSession({ runs: [run], messages: [{ role: "answer", text: "a" }] }),
        storedSession({ runs: [run], messages: [{ role: "system" as never, text: "x" }] }),
      ];
      for (const [index, record] of bad.entries()) {
        await assert.rejects(store.save(record), TypeError, `case ${index}`);
      }
      for (const fence of [{ runId: storedRun(2).id, epoch: 1 }, { runId: run.id, epoch: -1 }, { runId: run.id, epoch: 1.5 }]) {
        await assert.rejects(store.save(base, fence), TypeError, JSON.stringify(fence));
      }
      assert.deepEqual(await store.loadAll(), [base], "the saved record is unchanged");
    },
  },
  {
    name: "a request ID is used once per author across sessions (EREQUEST); a run never moves, disappears or changes its binding (ERUNS)",
    async run(store) {
      const run = storedRun(1);
      const a = storedSession({ id: "0a100000-0000-4000-8000-000000000000", runs: [run], messages: [{ role: "user", text: "q", runId: run.id }] });
      await store.save(a);
      const code = (expected: string) => (error: unknown) => error instanceof StoreError && error.code === expected;
      const b = (runs: StoredRun[]) => storedSession({ id: "0b100000-0000-4000-8000-000000000000", runs });
      await assert.rejects(store.save(b([{ ...storedRun(2), requestId: run.requestId }])), code(DUPLICATE_REQUEST), "the same author's request ID");
      await assert.rejects(store.save(b([run])), code(RUNS_CHANGED), "a run saved in another session");
      await assert.rejects(store.save(storedSession({ ...a, runs: [], messages: [] })), code(RUNS_CHANGED), "a saved run dropped");
      for (const change of [{ seq: 0 }, { authorId: 7 }, { requestId: "other" }, { contentHash: "d".repeat(64) }, { prompt: "rewritten" }, { createdAt: "2026-12-20T09:00:00.000Z" }]) {
        await assert.rejects(store.save({ ...a, runs: [{ ...run, ...change }] }), code(RUNS_CHANGED), JSON.stringify(change));
      }
      const repo = repositorySession({ id: "0c100000-0000-4000-8000-000000000000", runs: [{ ...storedRun(3), repository: "c1-fixture/demo" }] });
      await store.save(repo);
      await assert.rejects(store.save({ ...repo, runs: [storedRun(3)], repository: undefined, branch: undefined, worktree: undefined, messages: [] }), code(RUNS_CHANGED), "a repository binding");
      assert.deepEqual(byId(await store.loadAll()), byId([a, repo]), "nothing was written");
      const other = b([{ ...storedRun(2), requestId: run.requestId, authorId: 7 }]);
      assert.equal(await store.save(other), "saved", "another author may use the same request ID");
      assert.deepEqual(byId(await store.loadAll()), byId([a, other, repo]));
    },
  },
  {
    name: "an older epoch writes nothing, fenced or not; the current one saves (A-31)",
    async run(store) {
      const run = storedRun(1, { state: "running", outcome: undefined, endedAt: undefined, epoch: 2 });
      const current = storedSession({ state: "running", partial: "", runs: [run], eventSeq: 3, messages: [{ role: "user", text: "go", runId: run.id }] });
      assert.equal(await store.save(current, { runId: run.id, epoch: 2 }), "saved");
      const stale = storedSession({
        ...current,
        title: "stale",
        state: "idle",
        partial: null,
        runs: [{ ...run, epoch: 1, state: "finished", outcome: "done", endedAt: "2026-12-20T10:09:00.000Z" }],
        eventSeq: 9,
        messages: [...current.messages, { role: "assistant", text: "LATE", runId: run.id }],
      });
      assert.equal(await store.save(stale, { runId: run.id, epoch: 1 }), "fenced", "the stale execution's fence");
      assert.equal(await store.save(stale), "fenced", "a run in the record is older than saved");
      const sameEpoch = storedSession({ ...stale, runs: [{ ...stale.runs[0]!, epoch: 2 }] });
      assert.equal(await store.save(sameEpoch, { runId: run.id, epoch: 1 }), "fenced", "the fence is older than the saved epoch");
      assert.deepEqual(await store.loadAll(), [current], "no run, session field, event sequence or message changed");
      const next = storedSession({ ...current, partial: "more", eventSeq: 4, runs: [{ ...run, epoch: 3 }] });
      assert.equal(await store.save(next, { runId: run.id, epoch: 3 }), "saved");
      const done = storedSession({ ...sameEpoch, runs: [{ ...stale.runs[0]!, epoch: 3 }] });
      assert.equal(await store.save(done, { runId: run.id, epoch: 3 }), "saved", "the current epoch saves");
      assert.deepEqual(await store.loadAll(), [done]);
    },
  },
  {
    name: "a newer execution's first save replaces what the older one saved after it loaded, history included (A-31, A-10)",
    async run(store) {
      const run = storedRun(1, { state: "running", outcome: undefined, endedAt: undefined });
      const loaded = storedSession({ state: "running", partial: "", runs: [run], messages: [{ role: "user", text: "go", runId: run.id }] });
      await store.save(loaded, { runId: run.id, epoch: 1 });
      const late = storedSession({ ...loaded, partial: "late", eventSeq: 2, messages: [...loaded.messages, { role: "assistant", text: "LATE", runId: run.id }] });
      assert.equal(await store.save(late, { runId: run.id, epoch: 1 }), "saved", "the older execution still holds the current epoch");
      const recovered = storedSession({ ...loaded, eventSeq: 1, runs: [{ ...run, epoch: 2 }] });
      assert.equal(await store.save(recovered, { runId: run.id, epoch: 2 }), "saved");
      assert.deepEqual(await store.loadAll(), [recovered], "the newer record whole, without the late reply");
      const next = storedSession({ ...recovered, eventSeq: 2, messages: [...recovered.messages, { role: "notice", text: "n", kind: "resume", runId: run.id }] });
      assert.equal(await store.save(next, { runId: run.id, epoch: 2 }), "saved");
      assert.deepEqual(await store.loadAll(), [next]);
    },
  },
];
