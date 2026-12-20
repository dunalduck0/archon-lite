// C-05 file store on real temporary storage: atomic replacement under interrupted writes
// and concurrent reads (A-10), forgiving loads with one diagnostic per skipped file, and
// refusal of unsafe IDs (A-09).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { IDENTITY_FILE, createFileStore } from "../../src/store/file-store.ts";
import { StoreError, TOOL_TEXT_BYTES, cutToolText } from "../../src/store/store.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { testDataDir } from "../support/isolation.ts";
import { storeContract, storedUser } from "../support/store-contract.ts";
import { OWNER_ID, WRITER_ID, formatOne, repositorySession, storedRun, storedSession, writerRecords } from "../support/store-records.ts";

const writerFile = resolve(import.meta.dirname, "../support/store-writer.ts");

async function folder(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const data = await testDataDir();
  t.after(() => data.remove());
  return join(data.dir, "sessions");
}

function storeIn(dir: string) {
  const logs: string[] = [];
  return { store: createFileStore(dir, { ownerId: OWNER_ID, log: (line) => logs.push(line) }), logs };
}

for (const contract of storeContract) {
  test(`store contract (file store): ${contract.name}`, async (t) => {
    const { store, logs } = storeIn(await folder(t));
    await contract.run(store);
    assert.deepEqual(logs, []);
  });
}

test("save writes <id>.json in a folder it creates; loadAll reads it back as saved", async (t) => {
  const dir = await folder(t);
  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), [], "a missing folder holds no sessions");
  const record = storedSession();
  await store.save(record);
  assert.deepEqual(await readdir(dir), [`${record.id}.json`], "no temporary file is left");
  assert.deepEqual(JSON.parse(await readFile(join(dir, `${record.id}.json`), "utf8")), record);
  const changed = storedSession({ state: "running", partial: "so far", messages: [{ role: "user", text: "next" }] });
  await store.save(changed);
  assert.deepEqual(await store.loadAll(), [changed], "the record is replaced as a whole");
  if (process.platform !== "win32") {
    assert.equal((await stat(dir)).mode & 0o777, 0o700, "the folder is owner-only");
    assert.equal((await stat(join(dir, `${record.id}.json`))).mode & 0o777, 0o600, "the file is owner-only");
  }
  assert.deepEqual(logs, []);
});

test("an interrupted writer process leaves the old or the new file, never a mix (A-10)", async (t) => {
  const dir = await folder(t);
  const [a, b] = writerRecords();
  const seen = new Set<string>();
  for (let run = 0; run < 6; run++) {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", writerFile, dir], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = once(child, "exit");
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    let out = "";
    while (!out.includes("ready") && child.exitCode === null) {
      const [chunk] = (await Promise.race([once(child.stdout, "data"), exited])) as [Buffer | number | null];
      if (Buffer.isBuffer(chunk)) out += chunk.toString();
    }
    assert.match(out, /ready/, `the writer started (${stderr.trim()})`);
    // Kill at a different point of the write cycle each run.
    await new Promise((r) => setTimeout(r, run * 7));
    child.kill("SIGKILL");
    await exited;
    clearTimeout(timer);

    const { store, logs } = storeIn(dir);
    const loaded = await store.loadAll();
    assert.deepEqual(logs, [], `run ${run}: the file is whole`);
    assert.equal(loaded.length, 1, `run ${run}`);
    const [record] = loaded as [StoredSession];
    assert.ok(record.title === a.title || record.title === b.title, `run ${run}: ${record.title}`);
    assert.deepEqual(record, record.title === a.title ? a : b, `run ${run}: exactly one whole version`);
    seen.add(record.title);
    const entries = await readdir(dir);
    assert.ok(entries.includes(`${WRITER_ID}.json`));
    assert.ok(entries.every((name) => name === `${WRITER_ID}.json` || /^\..+\.tmp$/.test(name)), entries.join(", "));
  }
  assert.ok(seen.size >= 1);
});

test("a reader during repeated saves sees only the whole old or new record (A-10)", async (t) => {
  const dir = await folder(t);
  const { store } = storeIn(dir);
  const [a, b] = writerRecords();
  await store.save(a);
  const file = join(dir, `${WRITER_ID}.json`);
  let writing = true;
  let saved = 0;
  const writer = (async () => {
    try {
      for (let i = 0; i < 20; i++) {
        try {
          await store.save(i % 2 === 0 ? b : a);
          saved++;
        } catch (error) {
          // Under this constant reading Windows can keep refusing the replacement past the store's
          // retries; Sessions logs that and saves again on the next change. Elsewhere it is a failure.
          if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        }
      }
    } finally {
      writing = false;
    }
  })();
  let reads = 0;
  while (writing) {
    // Leave the writer room to rename between reads: Windows refuses to replace a file that is open.
    await new Promise((r) => setTimeout(r, 15));
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      // Windows may refuse a read during the rename; it must never return a mixed file.
      const code = (error as NodeJS.ErrnoException).code;
      assert.ok(process.platform === "win32" && (code === "EPERM" || code === "EBUSY" || code === "ENOENT"), String(code));
      continue;
    }
    const parsed: unknown = JSON.parse(text);
    assert.ok(JSON.stringify(parsed) === JSON.stringify(a) || JSON.stringify(parsed) === JSON.stringify(b), "a whole version");
    reads++;
  }
  await writer;
  assert.ok(saved >= 10, `most saves went through (${saved} of 20)`);
  assert.ok(reads > 0, "the reader saw the file");
});

test("unreadable, invalid and wrong-shape files are skipped with one line each and left untouched (A-10)", async (t) => {
  const dir = await folder(t);
  const good = storedSession();
  const { store: writer } = storeIn(dir);
  await writer.save(good);
  const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
  const bad: Record<string, string> = {
    [`${id(1)}.json`]: "{ not json",
    [`${id(2)}.json`]: JSON.stringify(storedSession({ id: id(9) })), // the ID does not match the name
    [`${id(3)}.json`]: JSON.stringify({ ...storedSession({ id: id(3) }), version: 3 }),
    [`${id(4)}.json`]: JSON.stringify({ ...storedSession({ id: id(4) }), messages: [{ role: "system", text: "x" }] }),
    [`${id(5)}.json`]: JSON.stringify({ ...storedSession({ id: id(5) }), state: "paused" }),
    [`${id(6)}.json`]: JSON.stringify({ ...storedSession({ id: id(6) }), lastActivity: "yesterday" }),
    [`${id(7)}.json`]: "[]",
    [`${id(8)}.json`]: JSON.stringify({ ...storedSession({ id: id(8) }), sdkSessionId: 42 }),
    [`${id(9)}.json`]: JSON.stringify({ ...storedSession({ id: id(9) }), authorId: "4242" }),
    "notes.txt": "ignored",
    "ABCDEFAB-0000-4000-8000-000000000000.json": "ignored: not a lowercase session ID",
    [`.${good.id}.0123456789ab.tmp`]: "{ half a write",
  };
  for (const [name, text] of Object.entries(bad)) await writeFile(join(dir, name), text);
  // A folder named like a session file cannot be read as one.
  await mkdir(join(dir, `${id(0)}.json`));
  const before = new Map<string, { text: string; mtimeMs: number }>();
  for (const name of Object.keys(bad)) {
    before.set(name, { text: await readFile(join(dir, name), "utf8"), mtimeMs: (await stat(join(dir, name))).mtimeMs });
  }

  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), [good]);
  assert.deepEqual(logs, [
    `session file skipped: ${id(0)}.json (unreadable)`,
    `session file skipped: ${id(1)}.json (invalid JSON)`,
    `session file skipped: ${id(2)}.json (wrong shape)`,
    `session file skipped: ${id(3)}.json (wrong shape)`,
    `session file skipped: ${id(4)}.json (wrong shape)`,
    `session file skipped: ${id(5)}.json (wrong shape)`,
    `session file skipped: ${id(6)}.json (wrong shape)`,
    `session file skipped: ${id(7)}.json (wrong shape)`,
    `session file skipped: ${id(8)}.json (wrong shape)`,
    `session file skipped: ${id(9)}.json (wrong shape)`,
  ]);
  for (const [name, was] of before) {
    assert.equal(await readFile(join(dir, name), "utf8"), was.text, `${name} is unchanged`);
    assert.equal((await stat(join(dir, name))).mtimeMs, was.mtimeMs, `${name} was not rewritten`);
  }
  assert.ok((await stat(join(dir, `${id(0)}.json`))).isDirectory(), "never deleted");
});

test("save refuses IDs that are not session IDs and writes nothing", async (t) => {
  const dir = await folder(t);
  const { store } = storeIn(dir);
  for (const id of ["../escape", "x", "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE", `${storedSession().id}/x`]) {
    await assert.rejects(store.save(storedSession({ id })), /not a session ID/, id);
  }
  assert.deepEqual(await store.loadAll(), []);
  await assert.rejects(readdir(dir), { code: "ENOENT" }, "nothing was created");
});

test("a failed save rejects with a code-only storage error and leaves no file; a store that cannot be read rejects", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const blocked = join(data.dir, "sessions");
  await writeFile(blocked, "a file where the folder should be");
  const { store } = storeIn(blocked);
  await assert.rejects(store.save(storedSession()), (error: unknown) => {
    assert.ok(error instanceof StoreError, String(error));
    assert.match(error.code, /^E[A-Z]+$/);
    assert.equal(error.message, `storage error ${error.code}`, "no path or other detail");
    return true;
  });
  await assert.rejects(store.loadAll(), (error: unknown) => error instanceof StoreError && error.code === "ENOTDIR");
  assert.deepEqual(await readdir(data.dir), ["sessions"]);
});

test("v0.5 format 1 files with inconsistent repository or tool fields are skipped with one line and left untouched (C-05, A-10)", async (t) => {
  const dir = await folder(t);
  await mkdir(dir, { recursive: true });
  const good = repositorySession();
  const id = (n: number) => `0000000${n}-0000-4000-8000-00000000000a`;
  const tool = { role: "tool", text: "x", toolName: "read_file", summary: "a", status: "ok" };
  const bad: Array<Record<string, unknown>> = [
    { ...formatOne(repositorySession({ id: id(1) })), branch: undefined },
    { ...formatOne(storedSession({ id: id(2) })), worktree: "/w" },
    { ...formatOne(repositorySession({ id: id(3) })), messages: [{ ...tool, status: "done" }] },
    { ...formatOne(repositorySession({ id: id(4) })), messages: [{ role: "user", text: "u", status: "ok" }] },
    { ...formatOne(repositorySession({ id: id(5) })), messages: [{ ...tool, text: "x".repeat(4097) }] },
    { ...formatOne(repositorySession({ id: id(6) })), pendingTool: { toolName: "run_command", summary: "x" } },
    { ...formatOne(repositorySession({ id: id(7), state: "running", partial: "" })), pendingTool: "run_command" },
    { ...formatOne(repositorySession({ id: id(8) })), repository: 42 },
  ];
  await writeFile(join(dir, `${good.id}.json`), JSON.stringify(formatOne(good)));
  for (const record of bad) await writeFile(join(dir, `${String(record.id)}.json`), JSON.stringify(record));
  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), [good]);
  assert.deepEqual(logs, bad.map((record) => `session file skipped: ${String(record.id)}.json (wrong shape)`));
  for (const record of bad) assert.equal(await readFile(join(dir, `${String(record.id)}.json`), "utf8"), JSON.stringify(record), "never rewritten");
});

test("tool text is cut to 4 KB of UTF-8 without splitting a character (C-05)", () => {
  assert.equal(cutToolText("short"), "short");
  assert.equal(cutToolText("x".repeat(5000)), "x".repeat(TOOL_TEXT_BYTES));
  const cut = cutToolText(`x${"é".repeat(3000)}`);
  assert.equal(cut, `x${"é".repeat(2047)}`, "the last two-byte character that does not fit is dropped whole");
  assert.ok(Buffer.byteLength(cutToolText("\u{1F600}".repeat(2000)), "utf8") <= TOOL_TEXT_BYTES);
  assert.equal(cutToolText("\u{1F600}".repeat(2000)), "\u{1F600}".repeat(1024));
});
test("a v0.3 session file without an author loads as the owner's and is not rewritten (C-05)", async (t) => {
  const dir = await folder(t);
  await mkdir(dir, { recursive: true });
  const { authorId: _author, ...v03 } = formatOne(storedSession());
  const file = join(dir, `${v03.id}.json`);
  await writeFile(file, JSON.stringify(v03));
  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), [storedSession({ authorId: OWNER_ID })]);
  assert.equal(await readFile(file, "utf8"), JSON.stringify(v03), "left as it was until the next save");
  const other = createFileStore(dir, { ownerId: 99, log: () => {} });
  assert.equal((await other.loadAll())[0]?.authorId, 99, "the configured owner is the author");
  assert.deepEqual(logs, []);
  assert.throws(() => createFileStore(dir, { ownerId: 0 }), TypeError);
});

test("saves write format 2 with runs and the event sequence; a format 1 file loads without runs and is rewritten only by its next save (C-05)", async (t) => {
  const dir = await folder(t);
  await mkdir(dir, { recursive: true });
  const v05 = repositorySession();
  const file = join(dir, `${v05.id}.json`);
  await writeFile(file, JSON.stringify(formatOne(v05)));
  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), [v05], "no runs, event 0");
  assert.equal(await readFile(file, "utf8"), JSON.stringify(formatOne(v05)), "loading rewrites nothing");
  const run = storedRun(1, { repository: v05.repository });
  const next = { ...v05, runs: [run], eventSeq: 3, messages: [...v05.messages, { role: "question" as const, text: "which file?", runId: run.id }] };
  assert.equal(await store.save(next), "saved");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), next);
  assert.equal(JSON.parse(await readFile(file, "utf8")).version, 2);
  assert.deepEqual(await storeIn(dir).store.loadAll(), [next]);
  assert.deepEqual(logs, []);
});

test("format 1 files with run fields and format 2 files without them or without an author are wrong shape: skipped with one line, never rewritten (C-05, A-10)", async (t) => {
  const dir = await folder(t);
  await mkdir(dir, { recursive: true });
  const id = (n: number) => `0000000${n}-0000-4000-8000-00000000000b`;
  const run = storedRun(1);
  const withRun = (n: number) => storedSession({ id: id(n), runs: [run], messages: [{ role: "user", text: "u", runId: run.id }] });
  const { runs: _r, ...noRuns } = storedSession({ id: id(1) });
  const { eventSeq: _e, ...noEventSeq } = storedSession({ id: id(2) });
  const bad: Array<Record<string, unknown>> = [
    { ...storedSession({ id: id(0) }), authorId: null },
    noRuns,
    noEventSeq,
    { ...formatOne(storedSession({ id: id(3) })), runs: [] },
    { ...formatOne(withRun(4)), runs: [run] },
    { ...formatOne(storedSession({ id: id(5) })), messages: [{ role: "question", text: "?" }] },
    formatOne(withRun(6)),
    { ...withRun(7), state: "running" },
    { ...withRun(8), runs: [{ ...run, outcome: undefined }] },
    { ...withRun(9), eventSeq: -1 },
  ];
  for (const record of bad) await writeFile(join(dir, `${String(record.id)}.json`), JSON.stringify(record));
  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), []);
  assert.deepEqual(logs, bad.map((record) => `session file skipped: ${String(record.id)}.json (wrong shape)`));
  for (const record of bad) assert.equal(await readFile(join(dir, `${String(record.id)}.json`), "utf8"), JSON.stringify(record), "never rewritten");
});

test("a file whose run ID or author's request ID another session file already holds is skipped with one line and left untouched (C-05, A-30)", async (t) => {
  const dir = await folder(t);
  await mkdir(dir, { recursive: true });
  const run = storedRun(1);
  const first = storedSession({ id: "0a000000-0000-4000-8000-000000000000", runs: [run] });
  const sameRun = storedSession({ id: "0b000000-0000-4000-8000-000000000000", runs: [{ ...run, requestId: "other" }] });
  const sameRequest = storedSession({ id: "0c000000-0000-4000-8000-000000000000", runs: [storedRun(2, { requestId: run.requestId })] });
  // Skipped, sameRun still holds its other request ID.
  const chained = storedSession({ id: "0c800000-0000-4000-8000-000000000000", runs: [storedRun(5, { requestId: "other" })] });
  const otherAuthor = storedSession({ id: "0d000000-0000-4000-8000-000000000000", runs: [storedRun(3, { requestId: run.requestId, authorId: 7 })] });
  const texts = [first, sameRun, sameRequest, chained, otherAuthor].map((record) => [record.id, JSON.stringify(record)] as const);
  for (const [id, text] of texts) await writeFile(join(dir, `${id}.json`), text);
  const { store, logs } = storeIn(dir);
  assert.deepEqual(await store.loadAll(), [first, otherAuthor]);
  assert.deepEqual(logs, [
    `session file skipped: ${sameRun.id}.json (a run of another session)`,
    `session file skipped: ${sameRequest.id}.json (a run of another session)`,
    `session file skipped: ${chained.id}.json (a run of another session)`,
  ]);
  for (const [id, text] of texts) assert.equal(await readFile(join(dir, `${id}.json`), "utf8"), text, "never rewritten");
  await assert.rejects(store.save(storedSession({ id: "0e000000-0000-4000-8000-000000000000", runs: [storedRun(4, { requestId: run.requestId })] })), { code: "EREQUEST" });
});

test("a save never replaces a damaged session file: it refuses with EBADSESSION and the file stays (A-10)", async (t) => {
  const dir = await folder(t);
  await mkdir(dir, { recursive: true });
  const record = storedSession();
  const file = join(dir, `${record.id}.json`);
  for (const text of ["{ half", JSON.stringify({ ...record, version: 3 }), JSON.stringify({ ...record, authorId: undefined })]) {
    await writeFile(file, text);
    await assert.rejects(storeIn(dir).store.save(record), (error: unknown) => error instanceof StoreError && error.code === "EBADSESSION");
    assert.equal(await readFile(file, "utf8"), text);
  }
  assert.deepEqual(await readdir(dir), [`${record.id}.json`], "no temporary file is left");
});

test("two file stores over one folder, like an old and a new execution: the older epoch's saves are fenced whatever the timing (A-31)", async (t) => {
  const dir = await folder(t);
  const oldServer = storeIn(dir).store;
  const newServer = storeIn(dir).store;
  for (let round = 0; round < 8; round++) {
    const id = `0e${round}00000-0000-4000-8000-000000000000`;
    const run = storedRun(round, { requestId: `fence-${round}`, state: "running", outcome: undefined, endedAt: undefined });
    const first = storedSession({ id, state: "running", partial: "", runs: [run], messages: [{ role: "user", text: "go", runId: run.id }] });
    assert.equal(await oldServer.save(first, { runId: run.id, epoch: 1 }), "saved");
    const late = { ...first, partial: "LATE", eventSeq: 5 };
    const recovered = { ...first, title: "recovered", eventSeq: 2, runs: [{ ...run, epoch: 2 }] };
    const saves = [() => oldServer.save(late, { runId: run.id, epoch: 1 }), () => newServer.save(recovered, { runId: run.id, epoch: 2 })];
    if (round % 2 === 1) saves.reverse();
    await Promise.all(saves.map((save) => save()));
    assert.deepEqual((await newServer.loadAll()).find((s) => s.id === id), recovered, `round ${round}: the newer execution's record`);
    assert.equal(await oldServer.save(late, { runId: run.id, epoch: 1 }), "fenced", `round ${round}`);
    assert.equal(await oldServer.save(late), "fenced", `round ${round}: unfenced, its run is still older than saved`);
  }
  assert.deepEqual(
    (await newServer.loadAll()).map((s) => s.runs[0]?.epoch),
    Array.from({ length: 8 }, () => 2),
  );
});

test("users and browser sessions live in <dataDir>/identity.json, owner-only, replaced whole; malformed entries are dropped one by one", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const identityFile = join(data.dir, IDENTITY_FILE);
  const now = Date.parse("2026-12-20T00:00:00Z");
  const logs: string[] = [];
  const store = createFileStore(join(data.dir, "sessions"), { ownerId: OWNER_ID, now: () => now, log: (line) => logs.push(line) });
  const hash = (n: number) => n.toString(16).padStart(64, "0");
  const owner = storedUser();
  await writeFile(
    identityFile,
    JSON.stringify({
      version: 1,
      users: [owner, { ...owner, githubId: "4242" }, null],
      browserSessions: [
        { hash: hash(1), githubId: OWNER_ID, expiresAt: now + 1000 },
        { hash: hash(2), githubId: OWNER_ID, expiresAt: now - 1 },
        { hash: "x", githubId: OWNER_ID, expiresAt: now + 5 },
      ],
    }),
  );
  assert.deepEqual(await store.loadUsers(), [owner]);
  assert.deepEqual(await store.loadBrowserSessions(), [{ hash: hash(1), githubId: OWNER_ID, expiresAt: now + 1000 }]);
  await store.addBrowserSession({ hash: hash(3), githubId: OWNER_ID, expiresAt: now + 2000 });
  assert.deepEqual(JSON.parse(await readFile(identityFile, "utf8")), {
    version: 1,
    users: [owner],
    browserSessions: [
      { hash: hash(1), githubId: OWNER_ID, expiresAt: now + 1000 },
      { hash: hash(3), githubId: OWNER_ID, expiresAt: now + 2000 },
    ],
  });
  assert.deepEqual(await readdir(data.dir), [IDENTITY_FILE], "no temporary file is left");
  if (process.platform !== "win32") assert.equal((await stat(identityFile)).mode & 0o777, 0o600);
  // Sign-ins arriving together are all kept.
  await Promise.all([4, 5, 6, 7].map((n) => store.addBrowserSession({ hash: hash(n), githubId: OWNER_ID, expiresAt: now + 3000 + n })));
  assert.equal((await store.loadBrowserSessions()).length, 6);
  assert.deepEqual(logs, []);
});

test("a damaged identity.json is logged once, reads as empty, and is never overwritten; v0.3 access-tokens.json is ignored", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const identityFile = join(data.dir, IDENTITY_FILE);
  await writeFile(join(data.dir, "access-tokens.json"), JSON.stringify({ version: 1, tokens: [{ hash: "0".repeat(64), expires: Date.now() + 1e6 }] }));
  for (const damaged of ["{ not json", JSON.stringify({ version: 2, users: [], browserSessions: [] }), "[]", JSON.stringify({ version: 1, users: {} })]) {
    await writeFile(identityFile, damaged);
    const logs: string[] = [];
    const store = createFileStore(join(data.dir, "sessions"), { ownerId: OWNER_ID, log: (line) => logs.push(line) });
    assert.deepEqual(await store.loadUsers(), [], damaged);
    assert.deepEqual(await store.loadBrowserSessions(), []);
    await assert.rejects(store.saveUser(storedUser()), (error: unknown) => error instanceof StoreError && error.code === "EBADIDENTITY");
    await assert.rejects(store.addBrowserSession({ hash: "1".repeat(64), githubId: OWNER_ID, expiresAt: Date.now() + 1000 }), { code: "EBADIDENTITY" });
    assert.equal(await readFile(identityFile, "utf8"), damaged, "left as it was");
    assert.deepEqual(logs, [`identity file skipped: ${IDENTITY_FILE} (wrong shape); sign-ins are not saved until it is fixed or removed`]);
  }
  assert.deepEqual((await readdir(data.dir)).sort(), ["access-tokens.json", IDENTITY_FILE]);
});
