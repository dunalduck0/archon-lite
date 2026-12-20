// C-01 Main: port and data-folder configuration, loopback binding, start failures, shutdown,
// and restart recovery on the same data folder (after Ctrl+C or abrupt termination).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { KEY_FILE } from "../../src/access/access.ts";
import { DEFAULT_DATA_DIR, DEFAULT_HOST, DEFAULT_PORT, agentFolders, dataDirOf, parseHost, parsePort, runCli, sessionsFolder, startServer } from "../../src/main.ts";
import { RESTART_NOTICE, RESUME_NOTICE } from "../../src/sessions/sessions.ts";
import { fakeIo, freePort, occupiedPort, stopCli } from "../support/cli.ts";
import { testDataDir } from "../support/isolation.ts";
import { createScriptedAgent } from "../support/scripted-agent.ts";
import { assertPortReleased, onFreePort, request } from "../support/server-fixture.ts";

const mainFile = resolve(import.meta.dirname, "../../src/main.ts");
const crashServerFile = resolve(import.meta.dirname, "../support/crash-server.ts");

/** An address no machine has (TEST-NET-1, RFC 5737): binding it fails without any network. */
const ABSENT_HOST = "192.0.2.1";
/** A loopback-range address other than 127.0.0.1: off loopback for Archon-Lite, yet LAN-independent. */
const OTHER_LOOPBACK = "127.0.0.2";

test("ARCHON_HOST defaults to 127.0.0.1 and accepts only IPv4 addresses other than the wildcard", () => {
  assert.equal(DEFAULT_HOST, "127.0.0.1");
  assert.equal(parseHost(undefined), "127.0.0.1");
  assert.equal(parseHost(""), "127.0.0.1");
  for (const good of ["127.0.0.1", "192.168.1.55", "127.0.0.2", "10.0.0.1"]) assert.equal(parseHost(good), good);
  for (const bad of ["0.0.0.0", "::", "::1", "localhost", "256.1.1.1", " 127.0.0.1", "192.168.1", "192.168.1.55:4110", "0", "*", "[::1]"]) {
    assert.equal(parseHost(bad), undefined, bad);
  }
});

test("ARCHON_PORT defaults to 4100 and accepts only port numbers", () => {
  assert.equal(DEFAULT_PORT, 4100);
  assert.equal(parsePort(undefined), 4100);
  assert.equal(parsePort(""), 4100);
  assert.equal(parsePort("4150"), 4150);
  assert.equal(parsePort("65535"), 65535);
  for (const bad of ["abc", "0", "65536", "41.5", " 4100", "-1", "4100x", "0x1004", "999999"]) {
    assert.equal(parsePort(bad), undefined, bad);
  }
});

test("ARCHON_DATA_DIR defaults to ./data in the working folder and holds the SDK home and workspace", () => {
  assert.equal(DEFAULT_DATA_DIR, "data");
  assert.equal(dataDirOf(undefined), resolve("data"));
  assert.equal(dataDirOf(""), resolve("data"));
  assert.equal(dataDirOf("elsewhere/x"), resolve("elsewhere/x"));
  const absolute = resolve("/tmp/archon");
  assert.equal(dataDirOf(absolute), absolute);
  assert.deepEqual(agentFolders(absolute), {
    copilotHome: join(absolute, "copilot"),
    workingDirectory: join(absolute, "workspace"),
  });
});

test("the server listens on 127.0.0.1 only (A-01)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const agent = createScriptedAgent();
  const { port, value: server } = await onFreePort((p) => startServer({ port: p, agent, dataDir: data.dir }));
  try {
    assert.equal(server.url, `http://127.0.0.1:${port}`);
    assert.equal((await request(port)).status, 200);
    const external = Object.values(networkInterfaces())
      .flat()
      .find((info) => info && info.family === "IPv4" && !info.internal);
    for (const address of [external?.address, "::1"].filter((a): a is string => a !== undefined)) {
      const outcome = await new Promise<string>((done) => {
        const socket = connect({ port, host: address, timeout: 2000 });
        socket.once("connect", () => {
          socket.destroy();
          done("connected");
        });
        socket.once("timeout", () => {
          socket.destroy();
          done("timeout");
        });
        socket.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? "error"));
      });
      assert.notEqual(outcome, "connected", `reachable on ${address}`);
    }
  } finally {
    await server.close();
  }
  assert.ok(agent.closed, "close() closes the adapter");
  await assertPortReleased(port);
});

test("runCli serves on ARCHON_PORT, prints the URL, and stopping closes the adapter and frees the port", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(io);
  assert.deepEqual(io.failed, []);
  assert.deepEqual(io.printed, [`Archon-Lite is running at http://127.0.0.1:${port} (Ctrl+C to stop)`]);
  assert.equal((await request(port)).status, 200);
  assert.ok(io.stop, "a stop handler is registered");
  io.stop();
  const deadline = Date.now() + 5000;
  while (io.exits.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(io.exits, [0]);
  assert.equal(io.agents.length, 1);
  assert.ok(io.agents[0]?.closed, "Ctrl+C closes the adapter");
  await assertPortReleased(port);
});

test("runCli creates the data folder, the SDK home and the empty workspace, and gives them to the adapter", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const dataDir = join(data.dir, "nested", "data");
  const port = await freePort();
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: dataDir });
  await runCli(io);
  try {
    assert.deepEqual(io.failed, []);
    assert.deepEqual(io.agents[0]?.folders, agentFolders(dataDir));
    assert.ok((await stat(join(dataDir, "copilot"))).isDirectory());
    assert.ok((await stat(join(dataDir, "workspace"))).isDirectory());
    if (process.platform !== "win32") {
      assert.equal((await stat(join(dataDir, "copilot"))).mode & 0o777, 0o700, "the SDK home is owner-only");
    }
  } finally {
    io.stop?.();
    const deadline = Date.now() + 5000;
    while (io.exits.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  }
  await assertPortReleased(port);
});

test("runCli refuses a nonempty workspace or an unusable data folder with one line and exit code 1", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();

  const dirty = join(data.dir, "dirty");
  await mkdir(join(dirty, "workspace"), { recursive: true });
  await writeFile(join(dirty, "workspace", "left-over.txt"), "x");
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: dirty });
  await runCli(io);
  assert.deepEqual(io.failed, [`archon-lite: ${join(dirty, "workspace")} must be empty; it is the agent's working folder.`]);
  assert.deepEqual(io.exits, [1]);
  assert.deepEqual(io.printed, []);
  assert.equal(io.agents.length, 0, "no adapter is created");

  const file = join(data.dir, "a-file");
  await writeFile(file, "not a folder");
  const bad = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: file });
  await runCli(bad);
  assert.equal(bad.failed.length, 1);
  assert.match(bad.failed[0] ?? "", /^archon-lite: could not prepare the data folder .+ \([A-Z]+\)\. Set ARCHON_DATA_DIR to a writable folder\.$/);
  assert.deepEqual(bad.exits, [1]);
  assert.equal(bad.agents.length, 0);
  await assertPortReleased(port);
});

test("runCli reports an invalid ARCHON_PORT as one line and exit code 1", async () => {
  for (const value of ["abc", "70000", "0"]) {
    const io = fakeIo({ ARCHON_PORT: value });
    await runCli(io);
    assert.deepEqual(io.failed, ["archon-lite: ARCHON_PORT must be a whole number from 1 to 65535."]);
    assert.deepEqual(io.exits, [1]);
    assert.deepEqual(io.printed, []);
    assert.equal(io.agents.length, 0, "no adapter is created");
  }
});

test("runCli reports an occupied port as one line and exit code 1, closing the adapter", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const held = await occupiedPort();
  try {
    const io = fakeIo({ ARCHON_PORT: String(held.port), ARCHON_DATA_DIR: data.dir });
    await runCli(io);
    assert.deepEqual(io.failed, [`archon-lite: port ${held.port} is already in use. Set ARCHON_PORT to another port.`]);
    assert.deepEqual(io.exits, [1]);
    assert.ok(io.agents[0]?.closed);
  } finally {
    await held.release();
  }
});

test("runCli: ARCHON_STORE must be file or postgres; postgres needs a password-free URL, a password file and a reachable database (one line, exit 1)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const passwordFile = join(data.dir, "db-password");
  await writeFile(passwordFile, "not-a-real-password\n");
  const closed = await freePort();
  const url = `postgres://archon@127.0.0.1:${closed}/archon`;
  const port = await freePort();
  const cases: Array<[Record<string, string>, string | RegExp]> = [
    [{ ARCHON_STORE: "sqlite" }, "archon-lite: ARCHON_STORE must be file or postgres."],
    [{ ARCHON_STORE: "Postgres" }, "archon-lite: ARCHON_STORE must be file or postgres."],
    [{ ARCHON_STORE: "postgres" }, "archon-lite: ARCHON_STORE=postgres needs ARCHON_DATABASE_URL and ARCHON_DATABASE_PASSWORD_FILE."],
    [{ ARCHON_STORE: "postgres", ARCHON_DATABASE_URL: url }, "archon-lite: ARCHON_STORE=postgres needs ARCHON_DATABASE_URL and ARCHON_DATABASE_PASSWORD_FILE."],
    [
      { ARCHON_STORE: "postgres", ARCHON_DATABASE_URL: `postgres://archon:hunter2@127.0.0.1:${closed}/archon`, ARCHON_DATABASE_PASSWORD_FILE: passwordFile },
      "archon-lite: ARCHON_DATABASE_URL must not contain a password; put it in the file named by ARCHON_DATABASE_PASSWORD_FILE.",
    ],
    [
      { ARCHON_STORE: "postgres", ARCHON_DATABASE_URL: url, ARCHON_DATABASE_PASSWORD_FILE: join(data.dir, "missing") },
      `archon-lite: could not read the database password file ${join(data.dir, "missing")} (ENOENT).`,
    ],
    [
      { ARCHON_STORE: "postgres", ARCHON_DATABASE_URL: url, ARCHON_DATABASE_PASSWORD_FILE: passwordFile },
      `archon-lite: could not reach the database at 127.0.0.1:${closed} (ECONNREFUSED). Run npm run remote -- db up.`,
    ],
  ];
  for (const [env, line] of cases) {
    const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...env });
    await runCli(io);
    assert.deepEqual(io.failed, [line], JSON.stringify(env));
    assert.deepEqual(io.exits, [1]);
    assert.deepEqual(io.printed, []);
    assert.equal(io.agents.length, 0, "the store opens before the adapter is created");
    assert.ok(!io.failed.join("").includes("hunter2") && !io.failed.join("").includes("not-a-real-password"));
  }
  await assertPortReleased(port);
  // The default and an explicit `file` keep the v0.2 files.
  for (const store of [undefined, "file"]) {
    const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_STORE: store });
    await runCli(io);
    try {
      assert.deepEqual(io.failed, []);
      const created = await request(port, { path: "/sessions", form: { prompt: `kept by ${store ?? "default"}` } });
      assert.equal(created.status, 303);
      await settledPage(port, String(created.headers.location));
    } finally {
      await stopCli(io);
    }
    assert.deepEqual(io.exits, [0]);
  }
  assert.equal((await readdir(sessionsFolder(data.dir))).filter((name) => name.endsWith(".json")).length, 2);
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `node src/main.ts` as `npm start` does, with a disposable data folder; never opens a conversation. */
async function runMain(env: Record<string, string> & { ARCHON_DATA_DIR: string }, untilOutput?: (stdout: string) => boolean): Promise<Run & { kill(): Promise<Run> }> {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", mainFile], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const run: Run = { code: null, stdout: "", stderr: "" };
  child.stdout.on("data", (chunk: Buffer) => (run.stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (run.stderr += chunk.toString()));
  const exited = once(child, "exit").then(([code]) => {
    run.code = typeof code === "number" ? code : null;
  });
  const timer = setTimeout(() => child.kill(), 15000);
  try {
    if (untilOutput) {
      while (!untilOutput(run.stdout) && run.code === null && child.exitCode === null) {
        await Promise.race([once(child.stdout, "data"), exited]);
      }
    } else {
      await exited;
    }
  } finally {
    if (!untilOutput) clearTimeout(timer);
  }
  return {
    ...run,
    async kill() {
      child.kill();
      await exited;
      clearTimeout(timer);
      return run;
    },
  };
}

test("node src/main.ts: invalid and occupied ports exit nonzero with one line", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const invalid = await runMain({ ARCHON_PORT: "not-a-port", ARCHON_DATA_DIR: data.dir });
  assert.equal(invalid.code, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr.trimEnd(), "archon-lite: ARCHON_PORT must be a whole number from 1 to 65535.");

  const held = await occupiedPort();
  try {
    const busy = await runMain({ ARCHON_PORT: String(held.port), ARCHON_DATA_DIR: data.dir });
    assert.equal(busy.code, 1);
    assert.equal(busy.stderr.trimEnd(), `archon-lite: port ${held.port} is already in use. Set ARCHON_PORT to another port.`);
    assert.equal(busy.stderr.trimEnd().split("\n").length, 1);
  } finally {
    await held.release();
  }
});

test("node src/main.ts: a nonempty workspace exits nonzero with one line", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  await mkdir(join(data.dir, "workspace"));
  await writeFile(join(data.dir, "workspace", "left-over.txt"), "x");
  const run = await runMain({ ARCHON_PORT: String(await freePort()), ARCHON_DATA_DIR: data.dir });
  assert.equal(run.code, 1);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr.trimEnd(), `archon-lite: ${join(data.dir, "workspace")} must be empty; it is the agent's working folder.`);
});

test("node src/main.ts: ARCHON_PORT override prints the URL and serves the empty home", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const run = await runMain({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir }, (out) => out.includes(url));
  try {
    assert.equal(run.stdout.trim(), `Archon-Lite is running at ${url} (Ctrl+C to stop)`);
    const home = await request(port);
    assert.equal(home.status, 200);
    assert.match(home.body, /No sessions yet\./);
  } finally {
    const ended = await run.kill();
    assert.equal(ended.stderr, "", "nothing logged");
  }
  assert.ok((await stat(join(data.dir, "copilot"))).isDirectory(), "the SDK home is in ARCHON_DATA_DIR");
  assert.ok((await stat(join(data.dir, "workspace"))).isDirectory(), "the workspace is in ARCHON_DATA_DIR");
  await assertPortReleased(port);
});

/** GETs the page until it no longer shows a running reply. */
async function settledPage(port: number, path: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const res = await request(port, { path });
    assert.equal(res.status, 200, path);
    if (!res.body.includes("Copilot is replying")) return res.body;
    if (Date.now() > deadline) throw new Error(`${path} did not settle`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const count = (text: string, part: string) => text.split(part).length - 1;

test("runCli: a restart on the same data folder keeps every session and link; unusable session files are skipped and left alone", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const env = { ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir };
  const first = fakeIo(env);
  t.after(() => stopCli(first));
  await runCli(first);
  const created = await request(port, { path: "/sessions", form: { prompt: "remember me" } });
  assert.equal(created.status, 303);
  const path = String(created.headers.location);
  await settledPage(port, path);
  await stopCli(first);
  assert.deepEqual(first.exits, [0]);
  assert.deepEqual(first.failed, []);

  const bad = "99999999-9999-4999-8999-999999999999.json";
  const badPath = join(sessionsFolder(data.dir), bad);
  await writeFile(badPath, "{ not json");
  const before = await stat(badPath);

  const second = fakeIo(env);
  t.after(() => stopCli(second));
  await runCli(second);
  try {
    assert.deepEqual(second.failed, [`session file skipped: ${bad} (invalid JSON)`]);
    const home = await request(port);
    assert.equal(home.body.match(/<li><a href="\/sessions\//g)?.length, 1);
    assert.ok(home.body.includes(`href="${path}"`), "the old link is listed");
    const old = await request(port, { path });
    assert.equal(old.status, 200, "the old link works");
    assert.match(old.body, /<div class="text">remember me<\/div>/);
    assert.match(old.body, /<div class="text">Reply: remember me<\/div>/);
    assert.equal(await readFile(badPath, "utf8"), "{ not json", "the bad file is untouched");
    assert.equal((await stat(badPath)).mtimeMs, before.mtimeMs);
  } finally {
    await stopCli(second);
  }
  assert.deepEqual(second.exits, [0]);
  await assertPortReleased(port);
});

test("runCli: saved sessions that cannot be read at all stop startup with one line and exit code 1", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  await writeFile(sessionsFolder(data.dir), "a file where the sessions folder belongs");
  const port = await freePort();
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  t.after(() => stopCli(io));
  await runCli(io);
  assert.deepEqual(io.failed, [
    `archon-lite: could not read the saved sessions in ${sessionsFolder(data.dir)} (ENOTDIR). Check that folder or set ARCHON_DATA_DIR.`,
  ]);
  assert.deepEqual(io.exits, [1]);
  assert.deepEqual(io.printed, []);
  assert.ok(io.agents[0]?.closed, "the adapter is closed");
  await assertPortReleased(port);
});

test("abrupt termination mid-reply: the restart shows the last periodic save, one restart notice, and the session accepts messages", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", crashServerFile, data.dir], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  const guard = setTimeout(() => child.kill("SIGKILL"), 20000);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  let port = 0;
  let id = "";
  try {
    while (!/http:\/\/127\.0\.0\.1:\d+\n/.test(stdout)) {
      if (child.exitCode !== null) throw new Error(`crash server ended: ${stderr}`);
      await Promise.race([once(child.stdout, "data"), exited]);
    }
    port = Number(/:(\d+)\n/.exec(stdout)?.[1]);
    const created = await request(port, { path: "/sessions", form: { prompt: "crash" } });
    id = String(created.headers.location).slice("/sessions/".length);
    const file = join(sessionsFolder(data.dir), `${id}.json`);
    const deadline = Date.now() + 10000;
    for (;;) {
      const saved: unknown = JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
      if (typeof saved === "object" && saved !== null && "partial" in saved && saved.partial === "first second") break;
      if (Date.now() > deadline) throw new Error("no checkpoint with the whole partial was saved");
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.match((await request(port, { path: `/sessions/${id}` })).body, /Copilot is replying/, "still running when killed");
  } finally {
    child.kill("SIGKILL");
    await exited;
    clearTimeout(guard);
  }
  assert.equal(stderr, "", "the crash server logged nothing");
  await assertPortReleased(port);

  // Restart in this process on the same folder; the SDK's earlier sessions are gone, as after a lost runtime.
  const agent = createScriptedAgent();
  for (const round of [1, 2]) {
    const logs: string[] = [];
    const { port: again, value: server } = await onFreePort((p) => startServer({ port: p, agent, dataDir: data.dir, log: (line) => logs.push(line) }));
    try {
      const home = await request(again);
      assert.match(home.body, /state-failed/, `round ${round}: listed as failed`);
      const page = (await request(again, { path: `/sessions/${id}` })).body;
      assert.match(page, /<div class="text">first second<\/div>/, "the last saved partial");
      assert.equal(count(page, RESTART_NOTICE), 1, "one restart notice");
      assert.ok(!page.includes("Copilot is replying"));
      if (round === 2) {
        assert.equal((await request(again, { path: `/sessions/${id}/messages`, form: { prompt: "again" } })).status, 303);
        const after = await settledPage(again, `/sessions/${id}`);
        const order = [RESTART_NOTICE, `<div class="text">again</div>`, RESUME_NOTICE, `<div class="text">Reply to: again</div>`].map((text) => after.indexOf(text));
        assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > (order[i - 1] ?? 0))), `order: ${order.join(",")}`);
        assert.equal(count(after, RESTART_NOTICE), 1);
      }
      assert.deepEqual(logs, []);
    } finally {
      await server.close();
    }
    await assertPortReleased(again);
  }
  assert.deepEqual(agent.resumeIds, ["00000000-0000-4000-8000-000000000001"], "the saved SDK ID was tried first");
});

test("runCli refuses a wildcard or malformed ARCHON_HOST with one line and exit code 1, before anything is created", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  for (const value of ["0.0.0.0", "localhost", "::", "192.168.1.55:4110"]) {
    const dataDir = join(data.dir, "unused");
    const io = fakeIo({ ARCHON_HOST: value, ARCHON_PORT: String(DEFAULT_PORT), ARCHON_DATA_DIR: dataDir });
    await runCli(io);
    assert.deepEqual(io.failed, ["archon-lite: ARCHON_HOST must be an IPv4 address of this machine other than 0.0.0.0, such as 127.0.0.1."], value);
    assert.deepEqual(io.exits, [1]);
    assert.deepEqual(io.printed, []);
    assert.equal(io.agents.length, 0, "no adapter is created");
    await assert.rejects(stat(dataDir), { code: "ENOENT" }, "no data folder is created");
  }
  await assert.rejects(startServer({ host: "0.0.0.0", port: DEFAULT_PORT, agent: createScriptedAgent(), dataDir: data.dir }), /ARCHON_HOST must be/);
});

test("runCli reports an address this machine lacks, and an empty or unreadable key file, as one line and exit code 1", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const absent = fakeIo({ ARCHON_HOST: ABSENT_HOST, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(absent);
  assert.deepEqual(absent.failed, [`archon-lite: this machine has no address ${ABSENT_HOST}. Set ARCHON_HOST to one of its IPv4 addresses.`]);
  assert.deepEqual(absent.exits, [1]);
  assert.deepEqual(absent.printed, []);
  assert.ok(absent.agents[0]?.closed, "the adapter is closed");

  const keyFile = join(data.dir, KEY_FILE);
  await writeFile(keyFile, "");
  const empty = fakeIo({ ARCHON_HOST: ABSENT_HOST, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(empty);
  assert.deepEqual(empty.failed, [`archon-lite: the access key file ${keyFile} is empty. Delete it to create a new key.`]);
  assert.deepEqual(empty.exits, [1]);
  assert.ok(empty.agents[0]?.closed);

  await rm(keyFile);
  await mkdir(keyFile);
  const unreadable = fakeIo({ ARCHON_HOST: ABSENT_HOST, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(unreadable);
  assert.equal(unreadable.failed.length, 1);
  assert.match(unreadable.failed[0] ?? "", /^archon-lite: could not read the access key file .+ \(E[A-Z]+\)\. Fix it or delete it to create a new key\.$/);
  assert.deepEqual(unreadable.exits, [1]);
  assert.deepEqual(unreadable.printed, []);
  await assertPortReleased(port);
});

test("off loopback, runCli listens on ARCHON_HOST only, creates the key, prints where it is (never the key), and a sign-in survives a restart (A-01, A-12)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const env = { ARCHON_HOST: OTHER_LOOPBACK, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir };
  const at = { address: OTHER_LOOPBACK };
  const first = fakeIo(env);
  t.after(() => stopCli(first));
  await runCli(first);
  const keyFile = join(data.dir, KEY_FILE);
  const key = (await readFile(keyFile, "utf8")).trim();
  assert.deepEqual(first.failed, []);
  assert.deepEqual(first.printed, [
    `Archon-Lite is running at http://${OTHER_LOOPBACK}:${port} (Ctrl+C to stop)`,
    `Access key required; it is in ${keyFile}`,
  ]);
  assert.equal((await request(port, { ...at, path: "/healthz" })).body, "ok");
  assert.equal((await request(port, at)).status, 401, "pages need the key");
  await assert.rejects(request(port, { path: "/healthz" }), "nothing listens on 127.0.0.1");
  const signIn = await request(port, { ...at, path: "/access", form: { key } });
  assert.equal(signIn.status, 303);
  const cookie = { Cookie: String(signIn.headers["set-cookie"]?.[0]).split(";")[0] ?? "" };
  assert.equal((await request(port, { ...at, headers: cookie })).status, 200);
  await stopCli(first);
  assert.deepEqual(first.exits, [0]);
  await assertPortReleased(port, OTHER_LOOPBACK);

  const second = fakeIo(env);
  t.after(() => stopCli(second));
  await runCli(second);
  try {
    assert.equal((await readFile(keyFile, "utf8")).trim(), key, "the key is kept across restarts");
    assert.equal((await request(port, { ...at, headers: cookie })).status, 200, "still signed in after the restart");
    assert.equal((await request(port, at)).status, 401);
  } finally {
    await stopCli(second);
  }
  for (const line of [...first.printed, ...first.failed, ...second.printed, ...second.failed]) {
    assert.ok(!line.includes(key) && !line.includes(cookie.Cookie.slice("archon_access=".length)), "no key or token printed");
  }
  await assertPortReleased(port, OTHER_LOOPBACK);
});

test("node src/main.ts: a wildcard ARCHON_HOST exits nonzero with one line; another address serves health and the key form", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const wildcard = await runMain({ ARCHON_HOST: "0.0.0.0", ARCHON_PORT: String(await freePort()), ARCHON_DATA_DIR: data.dir });
  assert.equal(wildcard.code, 1);
  assert.equal(wildcard.stdout, "");
  assert.equal(wildcard.stderr.trimEnd(), "archon-lite: ARCHON_HOST must be an IPv4 address of this machine other than 0.0.0.0, such as 127.0.0.1.");

  const port = await freePort();
  const url = `http://${OTHER_LOOPBACK}:${port}`;
  const run = await runMain({ ARCHON_HOST: OTHER_LOOPBACK, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir }, (out) => out.includes("Access key"));
  let key = "";
  try {
    key = (await readFile(join(data.dir, KEY_FILE), "utf8")).trim();
    assert.equal(run.stdout.trim(), `Archon-Lite is running at ${url} (Ctrl+C to stop)\nAccess key required; it is in ${join(data.dir, KEY_FILE)}`);
    assert.equal((await request(port, { address: OTHER_LOOPBACK, path: "/healthz" })).body, "ok");
    assert.match((await request(port, { address: OTHER_LOOPBACK })).body, /Enter access key/);
  } finally {
    const ended = await run.kill();
    assert.equal(ended.stderr, "", "nothing logged");
    assert.ok(key !== "" && !ended.stdout.includes(key), "the key is never printed");
  }
  await assertPortReleased(port, OTHER_LOOPBACK);
});
