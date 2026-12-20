import assert from "node:assert/strict";
import test from "node:test";
import {
  createApp,
  resolveDevContainerRunnerFromEnv,
  resolveServerConfigFromEnv,
} from "../../src/index.ts";
import { InvalidBindHostError } from "../../src/web/index.ts";

test("resolveServerConfigFromEnv defaults to 127.0.0.1:4301, validates HOST/PORT, and rejects 0.0.0.0/::", () => {
  const defaults = resolveServerConfigFromEnv({});
  assert.equal(defaults.host, "127.0.0.1");
  assert.equal(defaults.port, 4301);

  const custom = resolveServerConfigFromEnv({
    HOST: "127.0.0.1",
    PORT: "4315",
  });
  assert.equal(custom.host, "127.0.0.1");
  assert.equal(custom.port, 4315);

  assert.throws(
    () => resolveServerConfigFromEnv({ HOST: "0.0.0.0" }),
    InvalidBindHostError,
  );
  assert.throws(
    () => resolveServerConfigFromEnv({ HOST: "::" }),
    InvalidBindHostError,
  );
  assert.throws(
    () => resolveServerConfigFromEnv({ HOST: "[::]" }),
    InvalidBindHostError,
  );

  assert.throws(
    () => resolveServerConfigFromEnv({ PORT: "not-a-number" }),
    /PORT/i,
  );
  assert.throws(
    () => resolveServerConfigFromEnv({ PORT: "70000" }),
    /PORT/i,
  );
});

test("createApp selects offline adapter and memory storage by default and allows live mode with per-user credentials", async () => {
  const app = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_AUTH_MODE: "standin",
      ARCHON_COPILOT_TOKEN: "ghp_ignored_shared",
    },
  });
  assert.equal(app.adapter.mode, "offline");
  assert.equal(app.github.mode, "live");
  assert.equal(app.identity.storageMode, "memory");
  assert.equal(app.sessions.storageMode, "memory");
  assert.equal(app.memory.storageMode, "memory");
  const addr = await app.start();
  try {
    const loginRes = await fetch(`${addr.url}/login`);
    assert.equal(loginRes.status, 200);
    const homeRes = await fetch(`${addr.url}/`, { redirect: "manual" });
    assert.equal(homeRes.status, 302);
    assert.equal(homeRes.headers.get("location"), "/login");
  } finally {
    await app.stop();
  }

  const liveApp = createApp({
    env: { HOST: "127.0.0.1", PORT: "0", ARCHON_AUTH_MODE: "standin", ARCHON_COPILOT_MODE: "live" },
  });
  assert.equal(liveApp.adapter.mode, "live");
  await liveApp.stop();

  // Production device auth mode defaults ARCHON_COPILOT_MODE to "live"
  const deviceDefaultApp = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_AUTH_MODE: "device",
      ARCHON_GITHUB_CLIENT_ID: "Ov23testclientid",
      ARCHON_ADMITTED_GITHUB_IDS: "1001",
    },
  });
  assert.equal(deviceDefaultApp.adapter.mode, "live");
  await deviceDefaultApp.stop();

  // Explicit ARCHON_COPILOT_MODE=offline overrides device default for tests
  const deviceOfflineApp = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_AUTH_MODE: "device",
      ARCHON_GITHUB_CLIENT_ID: "Ov23testclientid",
      ARCHON_ADMITTED_GITHUB_IDS: "1001",
      ARCHON_COPILOT_MODE: "offline",
    },
  });
  assert.equal(deviceOfflineApp.adapter.mode, "offline");
  await deviceOfflineApp.stop();
});

test("createApp wires DATABASE_URL to identity, sessions, and memory and fails startup when unready without memory fallback", async () => {
  const app = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_AUTH_MODE: "standin",
      DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:1/unready_db",
    },
  });
  assert.equal(app.identity.storageMode, "postgres");
  assert.equal(app.sessions.storageMode, "postgres");
  assert.equal(app.memory.storageMode, "postgres");
  await assert.rejects(() => app.start());
  assert.equal(app.web.address(), undefined);
  await app.stop();
});

test("resolveDevContainerRunnerFromEnv selects docker by default regardless of offline Copilot mode, accepts explicit standin, and runs orphan cleanup before recover", async () => {
  const defaultRunner = resolveDevContainerRunnerFromEnv({ ARCHON_COPILOT_MODE: "offline" });
  assert.equal(defaultRunner.kind, "docker");

  const standinRunner = resolveDevContainerRunnerFromEnv({
    ARCHON_DEVCONTAINER_RUNNER: "standin",
  });
  assert.equal(standinRunner.kind, "standin");

  assert.throws(
    () => resolveDevContainerRunnerFromEnv({ ARCHON_DEVCONTAINER_RUNNER: "invalid" }),
    /ARCHON_DEVCONTAINER_RUNNER/,
  );

  let cleanupCalled = 0;
  const app = createApp({
    env: { HOST: "127.0.0.1", PORT: "0", ARCHON_AUTH_MODE: "standin" },
    devContainerRunner: {
      kind: "standin",
      async runCommand() {
        throw new Error("not used");
      },
      async cleanupOrphanContainers() {
        cleanupCalled += 1;
        return [];
      },
    },
  });
  await app.start();
  try {
    assert.equal(cleanupCalled, 1);
  } finally {
    await app.stop();
  }
});
