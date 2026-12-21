// A-21 end to end over the real server, Identity and adapter: when the secret key is lost, the
// saved GitHub token can no longer be opened, so the next run fails with the signin-needed
// notice (never falling back to the host's login), and signing in again restores chat on a new
// per-user client that holds the new token.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { SECRET_KEY_FILE } from "../../src/identity/identity.ts";
import { NOTICES } from "../../src/sessions/sessions.ts";
import { runsEnded } from "../support/runs.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture } from "../support/server-fixture.ts";
import { OWNER } from "../support/sign-in.ts";

async function settled(f: Fixture, id: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const page = await f.request({ path: `/sessions/${id}` });
    if (runsEnded(page.body)) return page.body;
    if (Date.now() > deadline) throw new Error(`${id} did not finish`);
    await sleep(10);
  }
}

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

test("a lost secret key gives the signin-needed notice, never the host's login, and signing in again restores chat on a new client (A-21)", async (t) => {
  const f = await startFixture({ reply: (prompt) => ({ deltas: [`reply to ${prompt}`] }) });
  t.after(() => f.close());
  const created = await f.request({ path: "/sessions", form: { prompt: "first" } });
  assert.equal(created.status, 303);
  const id = String(created.headers.location).slice("/sessions/".length);
  assert.match(await settled(f, id), /reply to first/);
  const firstToken = f.github.issuedTokens[0];
  assert.equal(f.sdk.clients.length, 1);
  assert.equal(f.sdk.clients[0]?.gitHubToken, firstToken, "the turn ran on the owner's token");
  assert.equal(f.sdk.clients[0]?.copilotHome, join(f.dataDir, "copilot", "users", String(OWNER.id)));

  await rm(join(f.dataDir, SECRET_KEY_FILE));
  await f.restart();
  const sentBefore = f.sdk.sent.length;
  const lost = await f.request({ path: `/sessions/${id}/messages`, form: { prompt: "second" } });
  assert.equal(lost.status, 303, "the browser session itself still works");
  const page = await settled(f, id);
  assert.ok(page.includes(escaped(NOTICES["signin-needed"])), "the no-credentials notice is shown");
  assert.equal(f.sdk.sent.length, sentBefore, "nothing reached Copilot");
  assert.equal(f.sdk.clients.length, 1, "no client was made, so no host login was used");
  assert.ok(f.logs.some((line) => line.endsWith("turn failed: signin-needed (SigninNeeded)")), f.logs.join("\n"));

  await f.signIn();
  const again = await f.request({ path: `/sessions/${id}/messages`, form: { prompt: "third" } });
  assert.equal(again.status, 303);
  assert.match(await settled(f, id), /reply to third/);
  const secondToken = f.github.issuedTokens.at(-1);
  assert.notEqual(secondToken, firstToken);
  assert.equal(f.sdk.clients.length, 2, "a new client for the new sign-in");
  assert.equal(f.sdk.clients[1]?.gitHubToken, secondToken);
  assert.equal(f.sdk.clients[1]?.copilotHome, f.sdk.clients[0]?.copilotHome, "the same per-user Copilot home");
  for (const line of f.logs) assert.ok(!line.includes(String(firstToken)) && !line.includes(String(secondToken)), line);
});
