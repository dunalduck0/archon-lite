import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CopilotCredentialError } from "../../src/copilot-adapter/index.ts";
import { createApp, resolveServerConfigFromEnv } from "../../src/index.ts";
import { InvalidBindHostError } from "../../src/web/index.ts";

test("resolveServerConfigFromEnv defaults to 127.0.0.1:4301, validates HOST/PORT, rejects 0.0.0.0/::, and parses ARCHON_DATA_DIR", () => {
  const defaults = resolveServerConfigFromEnv({});
  assert.equal(defaults.host, "127.0.0.1");
  assert.equal(defaults.port, 4301);
  assert.equal(defaults.dataDir, undefined);

  const custom = resolveServerConfigFromEnv({
    HOST: "127.0.0.1",
    PORT: "4315",
    ARCHON_DATA_DIR: "/tmp/archon-data",
  });
  assert.equal(custom.host, "127.0.0.1");
  assert.equal(custom.port, 4315);
  assert.equal(custom.dataDir, "/tmp/archon-data");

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

test("createApp selects offline adapter without a token and rejects forced live mode without credentials", async () => {
  const app = createApp({ env: { HOST: "127.0.0.1", PORT: "0" } });
  assert.equal(app.adapter.mode, "offline");
  const addr = await app.start();
  try {
    const res = await fetch(`${addr.url}/`);
    assert.equal(res.status, 200);
  } finally {
    await app.stop();
  }

  assert.throws(
    () => createApp({ env: { ARCHON_COPILOT_MODE: "live" } }),
    CopilotCredentialError,
  );
});

test("createApp wires ARCHON_DATA_DIR and calls sessions.recover() before listening", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-lite-entry-"));
  try {
    const app1 = createApp({
      env: { HOST: "127.0.0.1", PORT: "0", ARCHON_DATA_DIR: dataDir },
    });
    const addr1 = await app1.start();
    let sessionId = "";
    try {
      const created = app1.sessions.createSession({ title: "Persisted Across App Restart" });
      sessionId = created.id;
      const submitRes = await fetch(`${addr1.url}/sessions/${sessionId}/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prompt: "[fixture:waiting] persist me" }),
      });
      assert.equal(submitRes.status, 201);

      // Wait until the run enters waiting state
      for (let i = 0; i < 50; i += 1) {
        const snap = app1.sessions.getSession(sessionId);
        if (snap.runs[0]?.status === "waiting") {
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(app1.sessions.getSession(sessionId).runs[0]?.status, "waiting");
    } finally {
      await app1.stop();
    }

    // Start second app instance on the same ARCHON_DATA_DIR
    const app2 = createApp({
      env: { HOST: "127.0.0.1", PORT: "0", ARCHON_DATA_DIR: dataDir },
    });
    const addr2 = await app2.start();
    try {
      const pageRes = await fetch(`${addr2.url}/sessions/${sessionId}`);
      assert.equal(pageRes.status, 200);
      const html = await pageRes.text();
      assert.match(html, /Persisted Across App Restart/);
      assert.match(html, /Which target environment should this run use\?/);
    } finally {
      await app2.stop();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
