// C-05 file store on real temporary storage: atomic replacement under interrupted writes
// and concurrent reads (A-10), forgiving loads with one diagnostic per skipped file, and
// refusal of unsafe IDs (A-09).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { TOKENS_FILE, createFileStore } from "../../src/store/file-store.ts";
import { StoreError } from "../../src/store/store.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { testDataDir } from "../support/isolation.ts";
import { storeContract } from "../support/store-contract.ts";
import { WRITER_ID, storedSession, writerRecords } from "../support/store-records.ts";

const writerFile = resolve(import.meta.dirname, "../support/store-writer.ts");

async function folder(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const data = await testDataDir();
  t.after(() => data.remove());
  return join(data.dir, "sessions");
}

function storeIn(dir: string) {
  const logs: string[] = [];
  return { store: createFileStore(dir, { log: (line) => logs.push(line) }), logs };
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
    [`${id(3)}.json`]: JSON.stringify({ ...storedSession({ id: id(3) }), version: 2 }),
    [`${id(4)}.json`]: JSON.stringify({ ...storedSession({ id: id(4) }), messages: [{ role: "system", text: "x" }] }),
    [`${id(5)}.json`]: JSON.stringify({ ...storedSession({ id: id(5) }), state: "paused" }),
    [`${id(6)}.json`]: JSON.stringify({ ...storedSession({ id: id(6) }), lastActivity: "yesterday" }),
    [`${id(7)}.json`]: "[]",
    [`${id(8)}.json`]: JSON.stringify({ ...storedSession({ id: id(8) }), sdkSessionId: 42 }),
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

test("tokens live in <dataDir>/access-tokens.json in the v0.2 format, owner-only, replaced whole; damage means no tokens", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const tokensFile = join(data.dir, TOKENS_FILE);
  const now = Date.parse("2026-12-20T00:00:00Z");
  const store = createFileStore(join(data.dir, "sessions"), { now: () => now });
  const hash = (n: number) => n.toString(16).padStart(64, "0");
  // A v0.2 file: { version: 1, tokens: [{ hash, expires }] }, with one expired and one malformed entry.
  await writeFile(
    tokensFile,
    JSON.stringify({ version: 1, tokens: [{ hash: hash(1), expires: now + 1000 }, { hash: hash(2), expires: now - 1 }, { hash: "x", expires: now + 5 }] }),
  );
  assert.deepEqual(await store.loadTokens(), [{ hash: hash(1), expiresAt: now + 1000 }]);
  await store.addToken({ hash: hash(3), expiresAt: now + 2000 });
  assert.deepEqual(JSON.parse(await readFile(tokensFile, "utf8")), {
    version: 1,
    tokens: [
      { hash: hash(1), expires: now + 1000 },
      { hash: hash(3), expires: now + 2000 },
    ],
  });
  assert.deepEqual(await readdir(data.dir), [TOKENS_FILE], "no temporary file is left");
  if (process.platform !== "win32") assert.equal((await stat(tokensFile)).mode & 0o777, 0o600);
  // Sign-ins arriving together are all kept.
  await Promise.all([4, 5, 6, 7].map((n) => store.addToken({ hash: hash(n), expiresAt: now + 3000 + n })));
  assert.equal((await store.loadTokens()).length, 6);
  for (const damaged of ["{ not json", JSON.stringify({ version: 2, tokens: [] }), "[]"]) {
    await writeFile(tokensFile, damaged);
    assert.deepEqual(await store.loadTokens(), [], damaged);
  }
});
