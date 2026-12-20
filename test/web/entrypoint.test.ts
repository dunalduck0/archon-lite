import assert from "node:assert/strict";
import test from "node:test";
import { CopilotCredentialError } from "../../src/copilot-adapter/index.ts";
import { createApp, resolveServerConfigFromEnv } from "../../src/index.ts";

test("resolveServerConfigFromEnv defaults to 127.0.0.1:4301 and validates HOST/PORT", () => {
  const defaults = resolveServerConfigFromEnv({});
  assert.equal(defaults.host, "127.0.0.1");
  assert.equal(defaults.port, 4301);

  const custom = resolveServerConfigFromEnv({ HOST: "127.0.0.1", PORT: "4315" });
  assert.equal(custom.host, "127.0.0.1");
  assert.equal(custom.port, 4315);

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
