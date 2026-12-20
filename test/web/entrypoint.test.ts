import assert from "node:assert/strict";
import test from "node:test";
import { createTestApp } from "../helpers/test-app.ts";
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

test("createApp enforces production live/device/postgres defaults and rejects standin/offline env switches", async () => {
  const testApp = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
    },
  });
  assert.equal(testApp.identity.storageMode, "memory");
  assert.equal(testApp.sessions.storageMode, "memory");
  assert.equal(testApp.memory.storageMode, "memory");
  const addr = await testApp.start();
  try {
    const loginRes = await fetch(`${addr.url}/login`);
    assert.equal(loginRes.status, 200);
    const homeRes = await fetch(`${addr.url}/`, { redirect: "manual" });
    assert.equal(homeRes.status, 302);
    assert.equal(homeRes.headers.get("location"), "/login");
  } finally {
    await testApp.stop();
  }

  // Production createApp requires device auth + live Copilot + live GitHub + DATABASE_URL
  assert.throws(
    () =>
      createApp({
        env: { HOST: "127.0.0.1", PORT: "0", ARCHON_AUTH_MODE: "standin" },
      }),
    /Production only supports "device"/,
  );
  assert.throws(
    () =>
      createApp({
        env: {
          HOST: "127.0.0.1",
          PORT: "0",
          ARCHON_AUTH_MODE: "device",
          ARCHON_GITHUB_CLIENT_ID: "Ov23testclientid",
          ARCHON_ADMITTED_GITHUB_IDS: "1001",
          DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:1/unready_db",
          ARCHON_COPILOT_MODE: "offline",
        },
      }),
    /Production only supports "live"/,
  );
});

test("createApp wires DATABASE_URL to identity, sessions, and memory and fails startup when unready without memory fallback", async () => {
  const app = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_AUTH_MODE: "device",
      ARCHON_GITHUB_CLIENT_ID: "Ov23testclientid",
      ARCHON_ADMITTED_GITHUB_IDS: "1001",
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

test("resolveDevContainerRunnerFromEnv selects docker only in production and runs orphan cleanup before recover", async () => {
  const defaultRunner = resolveDevContainerRunnerFromEnv({});
  assert.equal(defaultRunner.kind, "docker");

  assert.throws(
    () => resolveDevContainerRunnerFromEnv({ ARCHON_DEVCONTAINER_RUNNER: "standin" }),
    /ARCHON_DEVCONTAINER_RUNNER/,
  );
  assert.throws(
    () => resolveDevContainerRunnerFromEnv({ ARCHON_DEVCONTAINER_RUNNER: "invalid" }),
    /ARCHON_DEVCONTAINER_RUNNER/,
  );

  let cleanupCalled = 0;
  const app = createTestApp({
    env: { HOST: "127.0.0.1", PORT: "0" },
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
