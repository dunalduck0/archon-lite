// C-01 Main: port and data-folder configuration, loopback binding, HTTPS off 127.0.0.1 (A-20),
// the one-time Copilot home move, start failures, shutdown, restart recovery on the same
// data folder (after Ctrl+C or abrupt termination), and the capacity measured at start.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { availableParallelism, freemem, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { SECRET_KEY_FILE } from "../../src/identity/identity.ts";
import {
  DEFAULT_DATA_DIR,
  DEFAULT_GITHUB_API_URL,
  DEFAULT_GITHUB_OAUTH_URL,
  DEFAULT_HOST,
  DEFAULT_PORT,
  agentFolders,
  availableMemoryKiB,
  dataDirOf,
  moveCopilotHome,
  parseGitHubUrl,
  parseHost,
  parseOwnerId,
  parsePort,
  runCli,
  sessionsFolder,
  slotsFor,
} from "../../src/main.ts";
import { BLOCKED_NOTICES, RESTART_NOTICE } from "../../src/sessions/sessions.ts";
import { OWNER_ID } from "../support/store-records.ts";
import { GITHUB_ENV, fakeIo, freePort, occupiedPort, stopCli } from "../support/cli.ts";
import type { FakeGitHub } from "../support/fake-github.ts";
import { testDataDir } from "../support/isolation.ts";
import { runsEnded } from "../support/runs.ts";
import { createScriptedAgent } from "../support/scripted-agent.ts";
import { assertPortReleased, onFreePort, request } from "../support/server-fixture.ts";
import { OWNER, SCOPES_LINE, STRANGER, sessionCookieHeader, signInFlow, startGitHub, startTestServer } from "../support/sign-in.ts";
import { writeTestCertificate } from "../support/tls.ts";

const mainFile = resolve(import.meta.dirname, "../../src/main.ts");
const crashServerFile = resolve(import.meta.dirname, "../support/crash-server.ts");

/** An address no machine has (TEST-NET-1, RFC 5737): binding it fails without any network. */
const ABSENT_HOST = "192.0.2.1";
/** A loopback-range address other than 127.0.0.1: off loopback for Archon-Lite, yet LAN-independent. */
const OTHER_LOOPBACK = "127.0.0.2";
/** All a started server logs when nothing goes wrong: Main's capacity line (C-01). */
const CAPACITY_LINE = /^capacity: cores=[1-9]\d* memAvailableKiB=\d+ slots=[1-9]\d*\r?\n$/;
/** The capacity line, then the owner's sign-in scopes line, and nothing else. */
const CAPACITY_AND_SCOPES = /^capacity: cores=[1-9]\d* memAvailableKiB=\d+ slots=[1-9]\d*\r?\ngithub scopes: read:org repo \(sign-in\)\r?\n$/;

/** A fake GitHub for a CLI server (never on the same port number), and the settings that point runCli at it. */
async function gitHubFor(t: TestContext, port: number): Promise<{ github: FakeGitHub; env: Record<string, string> }> {
  let github = await startGitHub([OWNER, STRANGER]);
  while (github.port === port) {
    const taken = github;
    github = await startGitHub([OWNER, STRANGER]);
    await taken.close();
  }
  const started = github;
  t.after(() => started.close());
  return { github, env: { ARCHON_GITHUB_OAUTH_URL: github.url, ARCHON_GITHUB_API_URL: github.url } };
}

/** A throwaway certificate for `address` in `folder`, the settings naming it, and the CA a client trusts. */
async function tlsFor(folder: string, address: string): Promise<{ env: Record<string, string>; ca: Buffer }> {
  await mkdir(folder, { recursive: true });
  const { certFile, keyFile, pair } = await writeTestCertificate(folder, [address]);
  return { env: { ARCHON_TLS_CERT_FILE: certFile, ARCHON_TLS_KEY_FILE: keyFile }, ca: pair.cert };
}

/** Signs the owner in through the fake GitHub; the Cookie header for that browser session. */
async function signedIn(port: number, github: FakeGitHub, address = "127.0.0.1", ca?: Buffer): Promise<{ Cookie: string }> {
  const result = await signInFlow(port, github, {}, { address, ca });
  assert.ok(result.cookie, `signed in: ${result.final.status} ${result.final.body}`);
  return { Cookie: sessionCookieHeader(result.cookie) };
}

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
  const { port, value: server } = await onFreePort((p) => startTestServer({ port: p, agent, dataDir: data.dir }));
  try {
    assert.equal(server.url, `http://127.0.0.1:${port}`);
    assert.equal((await request(port, { path: "/signin" })).status, 200);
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

const GIB_KIB = 1024 * 1024;
/** 1.5 GiB in KiB: one run's memory share (C-01). */
const SLOT_KIB = 1.5 * GIB_KIB;

test("slots are max(1, min(⌊cores / 2⌋, ⌊available / 1.5 GiB⌋)) at every boundary (C-01)", () => {
  const plenty = 1000 * GIB_KIB;
  // CPU-bound, rounding down: 2 and 3 cores give 1, 4 and 5 give 2, 8 gives 4.
  for (const [cores, slots] of [[2, 1], [3, 1], [4, 2], [5, 2], [8, 4], [9, 4]] as const) assert.equal(slotsFor(cores, plenty), slots, `${cores} cores`);
  // Memory-bound, rounding down at each 1.5 GiB.
  for (const [kib, slots] of [[2 * SLOT_KIB - 1, 1], [2 * SLOT_KIB, 2], [3 * SLOT_KIB - 1, 2], [3 * SLOT_KIB, 3], [8_284_160, 5]] as const) assert.equal(slotsFor(64, kib), slots, `${kib} KiB`);
  // The minimum: one run even with one core or less than 1.5 GiB.
  for (const [cores, kib] of [[1, plenty], [64, SLOT_KIB - 1], [64, 0], [1, 0]] as const) assert.equal(slotsFor(cores, kib), 1, `${cores} cores, ${kib} KiB`);
  // The smaller of the two bounds wins.
  assert.equal(slotsFor(8, 8_284_160), 4, "8 cores and 7.9 GiB: CPU-bound");
  assert.equal(slotsFor(16, 4 * SLOT_KIB), 4, "16 cores and 6 GiB: memory-bound");
});

test("available memory is MemAvailable from /proc/meminfo, else the free memory in KiB (C-01)", () => {
  const meminfo = "MemTotal:       16303248 kB\nMemFree:          912344 kB\nMemAvailable:    8284160 kB\nBuffers:          123456 kB\n";
  assert.equal(availableMemoryKiB(meminfo, 1), 8_284_160);
  assert.equal(availableMemoryKiB(undefined, 5 * 1024 * 1024 + 1023), 5 * 1024, "no /proc/meminfo: os.freemem() in whole KiB");
  assert.equal(availableMemoryKiB("MemTotal:       16303248 kB\nMemFree:          912344 kB\n", 2048 * 1024), 2048, "no MemAvailable line: os.freemem()");
  assert.equal(availableMemoryKiB("XMemAvailable:    1 kB\n", 4096), 4, "only a whole MemAvailable line counts");
});

/** The home page's capacity footer and the fixed line behind it. */
const FOOTER = /<footer class="capacity">([^<]*)<\/footer>/;

/** Starts a test server with `capacity` (or measuring), signs the owner in, and returns the logged capacity lines and the home page's footer text. */
async function capacityShown(t: TestContext, capacity?: { cores: number; memAvailableKiB: number }): Promise<{ lines: string[]; footer: string | undefined }> {
  const data = await testDataDir();
  t.after(() => data.remove());
  const github = await startGitHub();
  t.after(() => github.close());
  const logs: string[] = [];
  const { port, value: server } = await onFreePort((p) => startTestServer({ port: p, agent: createScriptedAgent(), dataDir: data.dir, github, log: (line) => logs.push(line), capacity }));
  try {
    const home = await request(port, { path: "/", headers: await signedIn(port, github) });
    assert.equal(home.status, 200);
    return { lines: logs.filter((line) => line.startsWith("capacity: ")), footer: FOOTER.exec(home.body)?.[1] };
  } finally {
    await server.close();
  }
}

test("the measured capacity is logged once and shown at the foot of the home page with the same numbers (C-01, C-02, Flow 4.8)", async (t) => {
  const { lines, footer } = await capacityShown(t);
  assert.equal(lines.length, 1, lines.join("\n"));
  const [, cores, kib, slots] = /^capacity: cores=(\d+) memAvailableKiB=(\d+) slots=(\d+)$/.exec(lines[0] ?? "") ?? [];
  assert.equal(Number(cores), availableParallelism(), "cores as nproc reports them");
  assert.equal(Number(slots), slotsFor(Number(cores), Number(kib)), "slots follow the formula from the line's own numbers");
  let meminfo: string | undefined;
  try {
    meminfo = await readFile("/proc/meminfo", "utf8");
  } catch {
    meminfo = undefined;
  }
  const now = availableMemoryKiB(meminfo, freemem());
  assert.ok(Math.abs(Number(kib) - now) <= now / 4, `memory ${kib} KiB within 25% of ${now} KiB measured now`);
  const plural = Number(cores) === 1 ? "core" : "cores";
  assert.equal(footer, `Runs at a time: ${slots} (${cores} ${plural}, ${(Number(kib) / GIB_KIB).toFixed(1)} GiB available at start)`);
});

test("startServer({ capacity }) alone injects the measurement; slots, the line and the page agree at the floor, minimum and both bounds (C-01)", async (t) => {
  const cases = [
    { capacity: { cores: 8, memAvailableKiB: 8_284_160 }, line: "capacity: cores=8 memAvailableKiB=8284160 slots=4", footer: "Runs at a time: 4 (8 cores, 7.9 GiB available at start)" },
    { capacity: { cores: 9, memAvailableKiB: 100 * GIB_KIB }, line: `capacity: cores=9 memAvailableKiB=${100 * GIB_KIB} slots=4`, footer: "Runs at a time: 4 (9 cores, 100.0 GiB available at start)" },
    { capacity: { cores: 16, memAvailableKiB: 3 * SLOT_KIB - 1 }, line: `capacity: cores=16 memAvailableKiB=${3 * SLOT_KIB - 1} slots=2`, footer: "Runs at a time: 2 (16 cores, 4.5 GiB available at start)" },
    { capacity: { cores: 1, memAvailableKiB: 0 }, line: "capacity: cores=1 memAvailableKiB=0 slots=1", footer: "Runs at a time: 1 (1 core, 0.0 GiB available at start)" },
  ];
  for (const { capacity, line, footer } of cases) {
    const shown = await capacityShown(t, capacity);
    assert.deepEqual(shown, { lines: [line], footer }, JSON.stringify(capacity));
  }
});

test("an injected capacity must be whole numbers: at least one core and no negative memory (C-01)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  for (const capacity of [{ cores: 0, memAvailableKiB: 1 }, { cores: 1.5, memAvailableKiB: 1 }, { cores: Number.NaN, memAvailableKiB: 1 }, { cores: 2, memAvailableKiB: -1 }, { cores: 2, memAvailableKiB: Infinity }]) {
    const logs: string[] = [];
    await assert.rejects(
      onFreePort((p) => startTestServer({ port: p, agent: createScriptedAgent(), dataDir: data.dir, log: (line) => logs.push(line), capacity })),
      { message: "archon-lite: capacity needs a whole number of cores from 1 and of available KiB from 0." },
      JSON.stringify(capacity),
    );
    assert.deepEqual(logs, [], "nothing logged");
  }
});

test("runCli serves on ARCHON_PORT, prints the URL, and stopping closes the adapter and frees the port", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(io);
  assert.deepEqual(io.failed, []);
  assert.deepEqual(io.printed, [`Archon-Lite is running at http://127.0.0.1:${port} (Ctrl+C to stop)`]);
  assert.equal(io.capacity.length, 1, "one capacity line");
  assert.match(`${io.capacity[0]}\n`, CAPACITY_LINE);
  assert.equal((await request(port, { path: "/signin" })).status, 200);
  assert.equal((await request(port)).headers.location, "/signin", "pages need a sign-in");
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
  const { github, env: gitHubEnv } = await gitHubFor(t, port);
  for (const store of [undefined, "file"]) {
    const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_STORE: store, ...gitHubEnv });
    await runCli(io);
    try {
      assert.deepEqual(io.failed, []);
      const cookie = await signedIn(port, github);
      const created = await request(port, { path: "/sessions", form: { prompt: `kept by ${store ?? "default"}` }, headers: cookie });
      assert.equal(created.status, 303);
      await settledPage(port, String(created.headers.location), cookie);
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
    env: { ...process.env, ...GITHUB_ENV, ...env },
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

test("node src/main.ts: ARCHON_PORT override prints the URL and, after the owner signs in, serves the empty home", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const { github, env } = await gitHubFor(t, port);
  const run = await runMain({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...env }, (out) => out.includes(url));
  try {
    assert.equal(run.stdout.trim(), `Archon-Lite is running at ${url} (Ctrl+C to stop)`);
    const home = await request(port, { headers: await signedIn(port, github) });
    assert.equal(home.status, 200);
    assert.match(home.body, /No sessions yet\./);
  } finally {
    const ended = await run.kill();
    assert.match(ended.stderr, CAPACITY_AND_SCOPES, "nothing logged but the capacity and sign-in scopes lines");
  }
  assert.ok((await stat(join(data.dir, "copilot"))).isDirectory(), "the SDK home is in ARCHON_DATA_DIR");
  assert.ok((await stat(join(data.dir, "workspace"))).isDirectory(), "the workspace is in ARCHON_DATA_DIR");
  await assertPortReleased(port);
});

/** GETs the page (signed in) until it no longer shows a running reply. */
async function settledPage(port: number, path: string, cookie: { Cookie: string }): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const res = await request(port, { path, headers: cookie });
    assert.equal(res.status, 200, path);
    if (runsEnded(res.body)) return res.body;
    if (Date.now() > deadline) throw new Error(`${path} did not settle`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const count = (text: string, part: string) => text.split(part).length - 1;

test("runCli: a restart on the same data folder keeps every session, link and sign-in; unusable session files are skipped and left alone", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const { github, env: gitHubEnv } = await gitHubFor(t, port);
  const env = { ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...gitHubEnv };
  const first = fakeIo(env);
  t.after(() => stopCli(first));
  await runCli(first);
  const cookie = await signedIn(port, github);
  const created = await request(port, { path: "/sessions", form: { prompt: "remember me" }, headers: cookie });
  assert.equal(created.status, 303);
  const path = String(created.headers.location);
  await settledPage(port, path, cookie);
  await stopCli(first);
  assert.deepEqual(first.exits, [0]);
  assert.deepEqual(first.failed, [SCOPES_LINE]);

  const bad = "99999999-9999-4999-8999-999999999999.json";
  const badPath = join(sessionsFolder(data.dir), bad);
  await writeFile(badPath, "{ not json");
  const before = await stat(badPath);

  const second = fakeIo(env);
  t.after(() => stopCli(second));
  await runCli(second);
  try {
    assert.deepEqual(second.failed, [`session file skipped: ${bad} (invalid JSON)`]);
    const home = await request(port, { headers: cookie });
    assert.equal(home.status, 200, "still signed in after the restart");
    assert.equal(home.body.match(/<li><a href="\/sessions\//g)?.length, 1);
    assert.ok(home.body.includes(`href="${path}"`), "the old link is listed");
    const old = await request(port, { path, headers: cookie });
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

test("abrupt termination mid-reply: the restart shows the last periodic save and tries to recover the cut-off run; with its conversation lost it is blocked once, not failed as a v0.5 turn; a send queues behind it", async (t) => {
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
  let cookie = { Cookie: "" };
  try {
    while (!/http:\/\/127\.0\.0\.1:\d+ \S+\n/.test(stdout)) {
      if (child.exitCode !== null) throw new Error(`crash server ended: ${stderr}`);
      await Promise.race([once(child.stdout, "data"), exited]);
    }
    const ready = /:(\d+) (\S+)\n/.exec(stdout);
    port = Number(ready?.[1]);
    cookie = { Cookie: sessionCookieHeader(ready?.[2] ?? "") };
    const created = await request(port, { path: "/sessions", form: { prompt: "crash" }, headers: cookie });
    id = String(created.headers.location).slice("/sessions/".length);
    const file = join(sessionsFolder(data.dir), `${id}.json`);
    const deadline = Date.now() + 10000;
    for (;;) {
      const saved: unknown = JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
      if (typeof saved === "object" && saved !== null && "partial" in saved && saved.partial === "first second") break;
      if (Date.now() > deadline) throw new Error("no checkpoint with the whole partial was saved");
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.match((await request(port, { path: `/sessions/${id}`, headers: cookie })).body, /Copilot is replying/, "still running when killed");
  } finally {
    child.kill("SIGKILL");
    await exited;
    clearTimeout(guard);
  }
  assert.match(stderr, CAPACITY_AND_SCOPES, "the crash server logged nothing but the capacity and sign-in scopes lines");
  await assertPortReleased(port);

  // Restart in this process on the same folder; the SDK's earlier sessions are gone, as after a lost runtime,
  // so the recovery blocks the cut-off run with context-lost instead of starting it over (M-22).
  const agent = createScriptedAgent();
  for (const round of [1, 2]) {
    const logs: string[] = [];
    const { port: again, value: server } = await onFreePort((p) => startTestServer({ port: p, agent, dataDir: data.dir, log: (line) => logs.push(line) }));
    try {
      let page = "";
      const deadline = Date.now() + 10000;
      while (!/class="blocked-card"/.test((page = (await request(again, { path: `/sessions/${id}`, headers: cookie })).body))) {
        if (Date.now() > deadline) throw new Error(`round ${round}: the cut-off run was not blocked`);
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.match((await request(again, { headers: cookie })).body, /state-blocked">Blocked</, `round ${round}: listed as blocked`);
      assert.match(page, /<div class="text">first second<\/div>/, "the last saved partial joined the history");
      // Counted in what the page shows, not in the view it keeps for its script (M-23).
      const shown = page.replace(/ data-view="[^"]*"/, "");
      assert.equal(count(shown, BLOCKED_NOTICES["context-lost"]), 2, "the blocked notice entry and the card's reason");
      assert.equal(count(shown, RESTART_NOTICE), 0, "no v0.5 restart notice");
      if (round === 2) {
        assert.equal((await request(again, { path: `/sessions/${id}/messages`, form: { prompt: "again" }, headers: cookie })).status, 303);
        const after = (await request(again, { path: `/sessions/${id}`, headers: cookie })).body;
        assert.match(after, /<h2>Queued \(1\)<\/h2><ol><li data-run="[0-9a-f-]{36}">again</, "queued behind the blocked run");
      }
      const capacity = logs.findIndex((line) => CAPACITY_LINE.test(`${line}\n`));
      assert.notEqual(capacity, -1, "the capacity line");
      assert.deepEqual(logs.toSpliced(capacity, 1), round === 1 ? [`session ${id} run blocked: context-lost`] : [], "nothing else logged");
    } finally {
      await server.close();
    }
    await assertPortReleased(again);
  }
  assert.equal(agent.resumeIds.length, 1, "one resume was tried; the blocked run waits for its author after that");
  assert.equal(agent.sent.length, 0, "nothing was sent into a fresh conversation");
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
  await assert.rejects(startTestServer({ host: "0.0.0.0", port: DEFAULT_PORT, agent: createScriptedAgent(), dataDir: data.dir }), /ARCHON_HOST must be/);
});

test("runCli reports an address this machine lacks, and a damaged secret key file, as one line and exit code 1", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const { env: tlsEnv } = await tlsFor(join(data.dir, "tls"), ABSENT_HOST);
  const absent = fakeIo({ ARCHON_HOST: ABSENT_HOST, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...tlsEnv });
  await runCli(absent);
  assert.deepEqual(absent.failed, [`archon-lite: this machine has no address ${ABSENT_HOST}. Set ARCHON_HOST to one of its IPv4 addresses.`]);
  assert.deepEqual(absent.exits, [1]);
  assert.deepEqual(absent.printed, []);
  assert.ok(absent.agents[0]?.closed, "the adapter is closed");

  const keyFile = join(data.dir, SECRET_KEY_FILE);
  const key = (await readFile(keyFile, "utf8")).trim();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/, "created on first start");
  await writeFile(keyFile, "damaged");
  const damaged = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(damaged);
  assert.deepEqual(damaged.failed, [
    `archon-lite: the secret key file ${keyFile} is damaged. Restore it; deleting it signs everyone out and loses the saved GitHub tokens.`,
  ]);
  assert.deepEqual(damaged.exits, [1]);
  assert.equal(damaged.agents.length, 0, "Identity opens before the adapter");

  await rm(keyFile);
  await mkdir(keyFile);
  const unreadable = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(unreadable);
  assert.equal(unreadable.failed.length, 1);
  assert.match(unreadable.failed[0] ?? "", /^archon-lite: could not read the secret key file .+ \(E[A-Z]+\)\.$/);
  assert.deepEqual(unreadable.exits, [1]);
  assert.deepEqual(unreadable.printed, []);
  await assertPortReleased(port);
});

test("ARCHON_OWNER_GITHUB_ID is a positive whole number; GitHub URLs are https, or http on 127.0.0.1 or ARCHON_HOST, without credentials, query or fragment", () => {
  assert.equal(parseOwnerId("4242"), 4242);
  assert.equal(parseOwnerId("9007199254740991"), 9007199254740991);
  for (const bad of [undefined, "", "0", "-1", "01", "1.5", "4242 ", "octocat", "9007199254740992", "1e3"]) assert.equal(parseOwnerId(bad), undefined, String(bad));
  assert.equal(DEFAULT_GITHUB_OAUTH_URL, "https://github.com");
  assert.equal(DEFAULT_GITHUB_API_URL, "https://api.github.com");
  assert.equal(parseGitHubUrl(undefined, "https://github.com", "127.0.0.1"), "https://github.com");
  assert.equal(parseGitHubUrl("", "https://github.com", "127.0.0.1"), "https://github.com");
  assert.equal(parseGitHubUrl("https://ghe.example/", "x", "127.0.0.1"), "https://ghe.example");
  assert.equal(parseGitHubUrl("http://127.0.0.1:4150", "x", "127.0.0.1"), "http://127.0.0.1:4150");
  assert.equal(parseGitHubUrl("http://192.168.1.55:4150", "x", "192.168.1.55"), "http://192.168.1.55:4150");
  for (const bad of ["http://192.168.1.55:4150", "http://github.com", "ftp://github.com", "https://user:pw@github.com", "https://github.com/?x=1", "https://github.com/#x", "not a url"]) {
    assert.equal(parseGitHubUrl(bad, "x", "127.0.0.1"), undefined, bad);
  }
});

test("runCli refuses missing or bad owner and GitHub settings with one line naming the setting, before anything is created; no client secret is read", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const dataDir = join(data.dir, "unused");
  const urlLine = (name: string) => `archon-lite: ${name} must be an https URL (http only on 127.0.0.1 or ARCHON_HOST) without credentials, query or fragment.`;
  const cases: Array<[Record<string, string | undefined>, string | RegExp]> = [
    [{ ARCHON_OWNER_GITHUB_ID: undefined }, "archon-lite: ARCHON_OWNER_GITHUB_ID must be the owner's numeric GitHub ID."],
    [{ ARCHON_OWNER_GITHUB_ID: "octocat" }, "archon-lite: ARCHON_OWNER_GITHUB_ID must be the owner's numeric GitHub ID."],
    [{ ARCHON_GITHUB_CLIENT_ID: undefined }, "archon-lite: ARCHON_GITHUB_CLIENT_ID must be set to the GitHub app's client ID."],
    [{ ARCHON_GITHUB_CLIENT_ID: "has space" }, "archon-lite: ARCHON_GITHUB_CLIENT_ID must be set to the GitHub app's client ID."],
    [{ ARCHON_GITHUB_OAUTH_URL: "http://github.com" }, urlLine("ARCHON_GITHUB_OAUTH_URL")],
    [{ ARCHON_GITHUB_API_URL: "https://token@api.github.com" }, urlLine("ARCHON_GITHUB_API_URL")],
  ];
  for (const [env, line] of cases) {
    const io = fakeIo({ ARCHON_PORT: String(DEFAULT_PORT), ARCHON_DATA_DIR: dataDir, ...env });
    await runCli(io);
    assert.deepEqual(io.failed, [line], JSON.stringify(env));
    assert.deepEqual(io.exits, [1]);
    assert.deepEqual(io.printed, []);
    assert.equal(io.agents.length, 0);
    await assert.rejects(stat(dataDir), { code: "ENOENT" }, "no data folder is created");
  }
  // A leftover client-secret setting from the web flow is ignored: the device flow has no secret (C-10).
  const port = await freePort();
  const leftover = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: join(data.dir, "leftover"), ARCHON_GITHUB_CLIENT_SECRET_FILE: join(data.dir, "missing") });
  t.after(() => stopCli(leftover));
  await runCli(leftover);
  assert.deepEqual(leftover.failed, []);
  assert.deepEqual(leftover.printed, [`Archon-Lite is running at http://127.0.0.1:${port} (Ctrl+C to stop)`]);
  await stopCli(leftover);
  await assertPortReleased(port);
});

test("off loopback, runCli listens on ARCHON_HOST only; pages need the owner's sign-in, which survives a restart, and nothing secret is printed (A-01, A-19)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const { github, env: gitHubEnv } = await gitHubFor(t, port);
  const { env: tlsEnv, ca } = await tlsFor(join(data.dir, "tls"), OTHER_LOOPBACK);
  const env = { ARCHON_HOST: OTHER_LOOPBACK, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...gitHubEnv, ...tlsEnv };
  const at = { address: OTHER_LOOPBACK, ca };
  const first = fakeIo(env);
  t.after(() => stopCli(first));
  await runCli(first);
  assert.deepEqual(first.failed, []);
  assert.deepEqual(first.printed, [`Archon-Lite is running at https://${OTHER_LOOPBACK}:${port} (Ctrl+C to stop)`]);
  await assert.rejects(request(port, { address: OTHER_LOOPBACK, path: "/healthz" }), "no plain HTTP off 127.0.0.1");
  const foreign = await request(port, { ...at, path: "/signin", authority: `evil.example:${port}` });
  assert.equal(foreign.status, 400, "a foreign Host is refused over HTTPS");
  const httpOrigin = await request(port, { ...at, method: "POST", path: "/auth/github", form: {}, headers: { Origin: `http://${OTHER_LOOPBACK}:${port}` } });
  assert.equal(httpOrigin.status, 403, "an http Origin is foreign to the HTTPS site");
  assert.equal((await request(port, { ...at, path: "/healthz" })).body, "ok");
  assert.equal((await request(port, at)).headers.location, "/signin", "pages need a sign-in");
  await assert.rejects(request(port, { path: "/healthz" }), "nothing listens on 127.0.0.1");
  const stranger = await signInFlow(port, github, { as: STRANGER.id }, at);
  assert.equal(stranger.final.status, 403, "only the owner is admitted");
  const cookie = await signedIn(port, github, OTHER_LOOPBACK, ca);
  assert.equal((await request(port, { ...at, headers: cookie })).status, 200);
  await stopCli(first);
  assert.deepEqual(first.exits, [0]);
  await assertPortReleased(port, OTHER_LOOPBACK);

  const key = (await readFile(join(data.dir, SECRET_KEY_FILE), "utf8")).trim();
  if (process.platform !== "win32") assert.equal((await stat(join(data.dir, SECRET_KEY_FILE))).mode & 0o777, 0o600);
  const second = fakeIo(env);
  t.after(() => stopCli(second));
  await runCli(second);
  try {
    assert.equal((await readFile(join(data.dir, SECRET_KEY_FILE), "utf8")).trim(), key, "the key is kept across restarts");
    assert.equal((await request(port, { ...at, headers: cookie })).status, 200, "still signed in after the restart");
    assert.equal((await request(port, at)).status, 303);
  } finally {
    await stopCli(second);
  }
  const secrets = [key, cookie.Cookie.split("=")[1] ?? "-", ...github.issuedTokens, ...github.deviceCodes];
  for (const line of [...first.printed, ...first.failed, ...second.printed, ...second.failed]) {
    assert.ok(!secrets.some((secret) => line.includes(secret)), `nothing secret printed: ${line}`);
  }
  assert.deepEqual(first.failed, ["sign-in not admitted", SCOPES_LINE]);
  await assertPortReleased(port, OTHER_LOOPBACK);
});

test("node src/main.ts: a wildcard ARCHON_HOST exits nonzero with one line; another address serves health and the sign-in page", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const wildcard = await runMain({ ARCHON_HOST: "0.0.0.0", ARCHON_PORT: String(await freePort()), ARCHON_DATA_DIR: data.dir });
  assert.equal(wildcard.code, 1);
  assert.equal(wildcard.stdout, "");
  assert.equal(wildcard.stderr.trimEnd(), "archon-lite: ARCHON_HOST must be an IPv4 address of this machine other than 0.0.0.0, such as 127.0.0.1.");

  const port = await freePort();
  const plain = await runMain({ ARCHON_HOST: OTHER_LOOPBACK, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  assert.equal(plain.code, 1);
  assert.equal(plain.stdout, "");
  assert.equal(plain.stderr.trimEnd(), `archon-lite: serving on ${OTHER_LOOPBACK} needs HTTPS. Set ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE; plain HTTP is allowed only on 127.0.0.1.`);

  const { env: tlsEnv, ca } = await tlsFor(join(data.dir, "tls"), OTHER_LOOPBACK);
  const url = `https://${OTHER_LOOPBACK}:${port}`;
  const run = await runMain({ ARCHON_HOST: OTHER_LOOPBACK, ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...tlsEnv }, (out) => out.includes(url));
  const at = { address: OTHER_LOOPBACK, ca };
  try {
    assert.equal(run.stdout.trim(), `Archon-Lite is running at ${url} (Ctrl+C to stop)`);
    assert.equal((await request(port, { ...at, path: "/healthz" })).body, "ok");
    assert.match((await request(port, { ...at, path: "/signin" })).body, /Sign in with GitHub/);
    assert.equal((await request(port, at)).headers.location, "/signin");
  } finally {
    const ended = await run.kill();
    assert.match(ended.stderr, CAPACITY_LINE, "nothing logged but the capacity line");
  }
  await assertPortReleased(port, OTHER_LOOPBACK);
});

test("runCli needs both TLS files off 127.0.0.1, reads and checks them, and names the setting or file in one line without echoing the key (A-20)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const dataDir = join(data.dir, "unused");
  const { env: good } = await tlsFor(join(data.dir, "tls"), OTHER_LOOPBACK);
  const key = await readFile(good.ARCHON_TLS_KEY_FILE ?? "", "utf8");
  const garbage = join(data.dir, "garbage.pem");
  await writeFile(garbage, "-----BEGIN CERTIFICATE-----\nnot a certificate\n-----END CERTIFICATE-----\n");
  const other = await tlsFor(join(data.dir, "other"), OTHER_LOOPBACK);
  const missing = join(data.dir, "missing.pem");
  const off = { ARCHON_HOST: OTHER_LOOPBACK };
  const half = "archon-lite: set both ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE, or neither for plain HTTP on 127.0.0.1.";
  const invalid = "archon-lite: the TLS certificate and key are not a valid PEM pair. Check ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE.";
  const cases: Array<[Record<string, string | undefined>, string]> = [
    [{ ...off }, `archon-lite: serving on ${OTHER_LOOPBACK} needs HTTPS. Set ARCHON_TLS_CERT_FILE and ARCHON_TLS_KEY_FILE; plain HTTP is allowed only on 127.0.0.1.`],
    [{ ...off, ARCHON_TLS_CERT_FILE: good.ARCHON_TLS_CERT_FILE }, half],
    [{ ARCHON_TLS_KEY_FILE: good.ARCHON_TLS_KEY_FILE }, half],
    [{ ...off, ...good, ARCHON_TLS_CERT_FILE: missing }, `archon-lite: could not read the TLS certificate file ${missing} (ENOENT).`],
    [{ ...off, ...good, ARCHON_TLS_KEY_FILE: missing }, `archon-lite: could not read the TLS key file ${missing} (ENOENT).`],
    [{ ...off, ...good, ARCHON_TLS_CERT_FILE: garbage }, invalid],
    [{ ...off, ...good, ARCHON_TLS_KEY_FILE: good.ARCHON_TLS_CERT_FILE }, invalid],
    [{ ...off, ...good, ARCHON_TLS_KEY_FILE: other.env.ARCHON_TLS_KEY_FILE }, invalid],
  ];
  for (const [env, line] of cases) {
    const io = fakeIo({ ARCHON_PORT: String(DEFAULT_PORT), ARCHON_DATA_DIR: dataDir, ...env });
    await runCli(io);
    assert.deepEqual(io.failed, [line], JSON.stringify(env));
    assert.deepEqual(io.exits, [1]);
    assert.deepEqual(io.printed, []);
    assert.equal(io.agents.length, 0);
    assert.ok(!io.failed.join("").includes(key.slice(30, 60)), "the key is never echoed");
    await assert.rejects(stat(dataDir), { code: "ENOENT" }, "no data folder is created");
  }
  await assert.rejects(
    startTestServer({ host: OTHER_LOOPBACK, port: DEFAULT_PORT, agent: createScriptedAgent(), dataDir: data.dir }),
    /serving on 127\.0\.0\.2 needs HTTPS/,
    "startServer refuses plain HTTP off 127.0.0.1 too",
  );
});

test("on 127.0.0.1 a TLS pair is optional: with one, runCli serves HTTPS and the device sign-in works over it", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const { github, env: gitHubEnv } = await gitHubFor(t, port);
  const { env: tlsEnv, ca } = await tlsFor(join(data.dir, "tls"), "127.0.0.1");
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ...gitHubEnv, ...tlsEnv });
  t.after(() => stopCli(io));
  await runCli(io);
  try {
    assert.deepEqual(io.printed, [`Archon-Lite is running at https://127.0.0.1:${port} (Ctrl+C to stop)`]);
    assert.equal((await request(port, { ca, path: "/healthz" })).body, "ok");
    const start = await request(port, { ca, method: "POST", path: "/auth/github", form: {} });
    assert.equal(start.headers.location, "/signin/device", "no redirect URI: the device flow needs none");
    assert.ok(await signedIn(port, github, "127.0.0.1", ca));
  } finally {
    await stopCli(io);
  }
  await assertPortReleased(port);
});

/** A pre-v0.4 SDK home: entries straight in <dataDir>/copilot. */
async function legacyHome(copilotHome: string): Promise<void> {
  await mkdir(join(copilotHome, "session-state", "abc"), { recursive: true });
  await writeFile(join(copilotHome, "session-state", "abc", "events.jsonl"), "{}\n");
  await writeFile(join(copilotHome, "config.json"), "{}");
}

test("the first v0.4 start moves a legacy Copilot home into users/<ownerId> once, logging one line (C-01)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const copilotHome = join(data.dir, "copilot");
  await legacyHome(copilotHome);
  const port = await freePort();
  const env = { ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir };
  const first = fakeIo(env);
  t.after(() => stopCli(first));
  await runCli(first);
  await stopCli(first);
  const owner = join(copilotHome, "users", String(OWNER_ID));
  assert.deepEqual(first.failed, [`copilot home: moved ${copilotHome} into users/${OWNER_ID}`]);
  assert.deepEqual(await readdir(copilotHome), ["users"]);
  assert.deepEqual(await readdir(join(copilotHome, "users")), [String(OWNER_ID)]);
  assert.deepEqual((await readdir(owner)).sort(), ["config.json", "session-state"]);
  assert.equal(await readFile(join(owner, "session-state", "abc", "events.jsonl"), "utf8"), "{}\n");
  if (process.platform !== "win32") assert.equal((await stat(owner)).mode & 0o777, 0o700);

  const second = fakeIo(env);
  t.after(() => stopCli(second));
  await runCli(second);
  await stopCli(second);
  assert.deepEqual(second.failed, [], "nothing to move again");
  assert.deepEqual((await readdir(owner)).sort(), ["config.json", "session-state"]);
  // Entries that show up beside users/ later are left alone once the owner's folder exists.
  await writeFile(join(copilotHome, "stray.json"), "{}");
  assert.equal(await moveCopilotHome(copilotHome, OWNER_ID), false);
  assert.deepEqual((await readdir(copilotHome)).sort(), ["stray.json", "users"]);
  await assertPortReleased(port);
});

test("an interrupted move stops startup with one line; the next start finishes it without nesting (C-01)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const copilotHome = join(data.dir, "copilot");
  await legacyHome(copilotHome);
  // Half-moved: config.json already staged; session-state/ still at the top, and the staged copy
  // holds a conflicting non-empty session-state/ that blocks the rename.
  const staging = join(copilotHome, "users", `.moving-${OWNER_ID}`);
  await mkdir(join(staging, "session-state", "zzz"), { recursive: true });
  await writeFile(join(staging, "session-state", "zzz", "x"), "");
  await rename(join(copilotHome, "config.json"), join(staging, "config.json"));
  const port = await freePort();
  const env = { ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir };
  const blocked = fakeIo(env);
  await runCli(blocked);
  assert.equal(blocked.failed.length, 1);
  assert.match(
    blocked.failed[0] ?? "",
    new RegExp(`^archon-lite: could not move the Copilot home .+ into users/${OWNER_ID} \\(E[A-Z]+\\)\\. Start again to finish the move\\.$`),
  );
  assert.deepEqual(blocked.exits, [1]);
  assert.equal(blocked.agents.length, 0, "the adapter never starts");
  assert.deepEqual(blocked.printed, []);

  // The obstacle cleared, as after an interruption: the next start finishes the move.
  await rm(join(staging, "session-state"), { recursive: true });
  const rerun = fakeIo(env);
  t.after(() => stopCli(rerun));
  await runCli(rerun);
  await stopCli(rerun);
  assert.deepEqual(rerun.failed, [`copilot home: moved ${copilotHome} into users/${OWNER_ID}`]);
  const owner = join(copilotHome, "users", String(OWNER_ID));
  assert.deepEqual(await readdir(copilotHome), ["users"]);
  assert.deepEqual(await readdir(join(copilotHome, "users")), [String(OWNER_ID)], "no staging folder is left");
  assert.deepEqual((await readdir(owner)).sort(), ["config.json", "session-state"], "no nesting");
  assert.deepEqual(await readdir(join(owner, "session-state")), ["abc"]);
  await assertPortReleased(port);
});

test("moveCopilotHome resumes a staged move with nothing left at the top, and ignores an empty home", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const copilotHome = join(data.dir, "copilot");
  await mkdir(copilotHome);
  assert.equal(await moveCopilotHome(copilotHome, OWNER_ID), false, "a new install has nothing to move");
  assert.deepEqual(await readdir(copilotHome), []);
  await mkdir(join(copilotHome, "users", `.moving-${OWNER_ID}`, "session-state"), { recursive: true });
  assert.equal(await moveCopilotHome(copilotHome, OWNER_ID), true);
  assert.deepEqual(await readdir(join(copilotHome, "users")), [String(OWNER_ID)]);
  assert.deepEqual(await readdir(join(copilotHome, "users", String(OWNER_ID))), ["session-state"]);
});
