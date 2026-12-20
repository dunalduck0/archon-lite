// C-01 Main: port configuration, loopback binding, start failures and shutdown.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { Server } from "node:net";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import { DEFAULT_PORT, parsePort, runCli, startServer } from "../../src/main.ts";
import type { CliIo } from "../../src/main.ts";
import { createScriptedAgent } from "../support/scripted-agent.ts";
import type { ScriptedAgent } from "../support/scripted-agent.ts";
import { assertPortReleased, onFreePort, request } from "../support/server-fixture.ts";

const mainFile = resolve(import.meta.dirname, "../../src/main.ts");

function occupy(port: number): Promise<Server> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolvePromise(server));
  });
}

async function occupiedPort(): Promise<{ port: number; release(): Promise<void> }> {
  const { port, value } = await onFreePort(occupy);
  return {
    port,
    async release() {
      await new Promise<void>((r) => value.close(() => r()));
      await assertPortReleased(port);
    },
  };
}

/** A port in range that is free right now (released before returning). */
async function freePort(): Promise<number> {
  const held = await occupiedPort();
  await held.release();
  return held.port;
}

interface FakeIo extends CliIo {
  printed: string[];
  failed: string[];
  exits: number[];
  agents: ScriptedAgent[];
  stop?: () => void;
}

function fakeIo(env: Record<string, string | undefined>): FakeIo {
  const io: FakeIo = {
    env,
    printed: [],
    failed: [],
    exits: [],
    agents: [],
    createAgent() {
      const agent = createScriptedAgent();
      io.agents.push(agent);
      return agent;
    },
    print: (line) => io.printed.push(line),
    fail: (line) => io.failed.push(line),
    onStop(handler) {
      io.stop = handler;
    },
    exit: (code) => io.exits.push(code),
  };
  return io;
}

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

test("the server listens on 127.0.0.1 only (A-01)", async () => {
  const agent = createScriptedAgent();
  const { port, value: server } = await onFreePort((p) => startServer({ port: p, agent }));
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

test("runCli serves on ARCHON_PORT, prints the URL, and stopping closes the adapter and frees the port", async () => {
  const port = await freePort();
  const io = fakeIo({ ARCHON_PORT: String(port) });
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

test("runCli reports an occupied port as one line and exit code 1, closing the adapter", async () => {
  const held = await occupiedPort();
  try {
    const io = fakeIo({ ARCHON_PORT: String(held.port) });
    await runCli(io);
    assert.deepEqual(io.failed, [`archon-lite: port ${held.port} is already in use. Set ARCHON_PORT to another port.`]);
    assert.deepEqual(io.exits, [1]);
    assert.ok(io.agents[0]?.closed);
  } finally {
    await held.release();
  }
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `node src/main.ts` as `npm start` does; never opens a conversation. */
async function runMain(env: Record<string, string>, untilOutput?: (stdout: string) => boolean): Promise<Run & { kill(): Promise<Run> }> {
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

test("node src/main.ts: invalid and occupied ports exit nonzero with one line", async () => {
  const invalid = await runMain({ ARCHON_PORT: "not-a-port" });
  assert.equal(invalid.code, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr.trimEnd(), "archon-lite: ARCHON_PORT must be a whole number from 1 to 65535.");

  const held = await occupiedPort();
  try {
    const busy = await runMain({ ARCHON_PORT: String(held.port) });
    assert.equal(busy.code, 1);
    assert.equal(busy.stderr.trimEnd(), `archon-lite: port ${held.port} is already in use. Set ARCHON_PORT to another port.`);
    assert.equal(busy.stderr.trimEnd().split("\n").length, 1);
  } finally {
    await held.release();
  }
});

test("node src/main.ts: ARCHON_PORT override prints the URL and serves the empty home", async () => {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const run = await runMain({ ARCHON_PORT: String(port) }, (out) => out.includes(url));
  try {
    assert.equal(run.stdout.trim(), `Archon-Lite is running at ${url} (Ctrl+C to stop)`);
    const home = await request(port);
    assert.equal(home.status, 200);
    assert.match(home.body, /No sessions yet\./);
  } finally {
    const ended = await run.kill();
    assert.equal(ended.stderr, "", "nothing logged");
  }
  await assertPortReleased(port);
});
