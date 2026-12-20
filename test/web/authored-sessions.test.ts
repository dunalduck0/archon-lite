import assert from "node:assert/strict";
import test from "node:test";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { createWebServer } from "../../src/web/index.ts";

async function signInStandin(baseUrl: string, account: string): Promise<{ cookie: string }> {
  const res = await fetch(`${baseUrl}/auth/standin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ account }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie);
  return { cookie: setCookie.split(";")[0]! };
}

test("HTTP integration: turn ownership, forged author rejection (403), claimTurn handoff, submitter-only controls, and Home filter/sort URLs", async () => {
  const identity = createIdentityStore({
    authMode: "standin",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
    cookieSecret: "test-secret-m06-web-integration-32chars!",
  });
  await identity.migrate();
  await identity.setCredential("1001", "copilotToken", "standin-alice");
  await identity.setCredential("1002", "copilotToken", "standin-bob");

  const adapter = createCopilotAdapter({ mode: "offline" });
  const sessions = createSessionStore({ adapter, identity });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const alice = await signInStandin(url, "1001");
    const bob = await signInStandin(url, "1002");

    // 1. Alice creates a session (forged creatorId/authorId in body is ignored; server uses cookie actor)
    const createRes = await fetch(`${url}/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: alice.cookie,
      },
      body: new URLSearchParams({
        title: "Beta Shared Session",
        creatorId: "1002",
        authorId: "1002",
      }).toString(),
      redirect: "manual",
    });
    assert.equal(createRes.status, 303);
    const location = createRes.headers.get("location")!;
    const sessionId = location.replace("/sessions/", "");
    const snap1 = await sessions.getSession(sessionId);
    assert.equal(snap1.creatorId, "1001");
    assert.equal(snap1.turnHolderId, "1001");

    // 2. Bob views session page -> sees lock notice and Claim turn button
    const bobPageBefore = await fetch(`${url}/sessions/${sessionId}`, {
      headers: { Cookie: bob.cookie },
    });
    assert.equal(bobPageBefore.status, 200);
    const bobHtmlBefore = await bobPageBefore.text();
    assert.match(bobHtmlBefore, /Claim turn/);
    assert.match(bobHtmlBefore, /alice currently holds the turn/);

    // 3. Bob cannot submit a prompt before claiming turn (even with forged authorId) -> 403 without mutation
    const bobBlockedSubmit = await fetch(`${url}/sessions/${sessionId}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: bob.cookie,
      },
      body: JSON.stringify({ prompt: "forged prompt", authorId: "1001" }),
    });
    assert.equal(bobBlockedSubmit.status, 403);
    assert.equal((await sessions.getSession(sessionId)).runs.length, 0);

    // 4. Alice submits a waiting run
    const aliceSubmit = await fetch(`${url}/sessions/${sessionId}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: alice.cookie,
      },
      body: JSON.stringify({ prompt: "[fixture:waiting] deploy check" }),
    });
    assert.equal(aliceSubmit.status, 201);
    const aliceRunId = ((await aliceSubmit.json()) as { run: { id: string } }).run.id;

    // Wait for Alice's run to enter waiting
    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(sessionId)).runs[0]?.status === "waiting") {
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal((await sessions.getSession(sessionId)).runs[0]?.status, "waiting");

    // 5. Bob claims turn -> 200 JSON; racing claim + prompt leaves consistent state
    const claimRes = await fetch(`${url}/sessions/${sessionId}/turn/claim`, {
      method: "POST",
      headers: { Accept: "application/json", Cookie: bob.cookie },
    });
    assert.equal(claimRes.status, 200);
    const claimBody = (await claimRes.json()) as { session: { turnHolderId: string } };
    assert.equal(claimBody.session.turnHolderId, "1002");

    // 6. Bob renders session page: Alice's waiting run must NOT show Answer/Stop forms to Bob, only read-only note
    const bobPageWithWait = await fetch(`${url}/sessions/${sessionId}`, {
      headers: { Cookie: bob.cookie },
    });
    const bobHtmlWithWait = await bobPageWithWait.text();
    assert.match(bobHtmlWithWait, /Waiting for alice to answer/);
    assert.doesNotMatch(bobHtmlWithWait, new RegExp(`/runs/${aliceRunId}/answer`));
    assert.doesNotMatch(bobHtmlWithWait, new RegExp(`/runs/${aliceRunId}/stop`));

    // 7. Bob attempts direct POST to stop/answer Alice's run -> 403 without mutating state
    const bobStopAlice = await fetch(`${url}/sessions/${sessionId}/runs/${aliceRunId}/stop`, {
      method: "POST",
      headers: { Accept: "application/json", Cookie: bob.cookie },
    });
    assert.equal(bobStopAlice.status, 403);
    const bobAnswerAlice = await fetch(`${url}/sessions/${sessionId}/runs/${aliceRunId}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: bob.cookie },
      body: JSON.stringify({ answer: "forged-answer" }),
    });
    assert.equal(bobAnswerAlice.status, 403);
    assert.equal((await sessions.getSession(sessionId)).runs[0]?.status, "waiting");

    // 8. Bob submits a prompt while holding the turn -> 201 and Bob becomes a participant
    const bobSubmit = await fetch(`${url}/sessions/${sessionId}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: bob.cookie },
      body: JSON.stringify({ prompt: "Bob's own prompt" }),
    });
    assert.equal(bobSubmit.status, 201);

    // 9. Alice (even though Bob holds the turn) CAN answer her own waiting run -> 200
    const aliceAnswer = await fetch(`${url}/sessions/${sessionId}/runs/${aliceRunId}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: alice.cookie },
      body: JSON.stringify({ answer: "staging" }),
    });
    assert.equal(aliceAnswer.status, 200);

    // 10. Create a second session owned by Bob to test bookmarkable Home filters & sorts
    const bobCreate = await fetch(`${url}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: bob.cookie },
      body: new URLSearchParams({ title: "Alpha Bob Session" }).toString(),
      redirect: "manual",
    });
    assert.equal(bobCreate.status, 303);

    // Combined filter: creator=1001&participant=me (as Bob) -> only Beta Shared Session in Home list
    const filteredHome = await fetch(`${url}/?creator=1001&participant=me`, {
      headers: { Cookie: bob.cookie },
    });
    assert.equal(filteredHome.status, 200);
    const filteredHtml = await filteredHome.text();
    const mainHtml = filteredHtml.slice(filteredHtml.indexOf("<main"));
    assert.match(mainHtml, /Beta Shared Session/);
    assert.doesNotMatch(mainHtml, /Alpha Bob Session/);
    assert.match(mainHtml, /Creator: <strong>alice<\/strong>/);

    // Sort by title asc -> Alpha Bob Session appears before Beta Shared Session in Home list
    const sortedAsc = await fetch(`${url}/?sort=title&dir=asc`, {
      headers: { Cookie: alice.cookie },
    });
    const sortedAscHtml = await sortedAsc.text();
    const sortedAscMain = sortedAscHtml.slice(sortedAscHtml.indexOf("<main"));
    assert.ok(
      sortedAscMain.indexOf("Alpha Bob Session") < sortedAscMain.indexOf("Beta Shared Session"),
      "expected Alpha before Beta in title asc sort",
    );

    // Sort by title desc -> Beta Shared Session appears before Alpha Bob Session in Home list
    const sortedDesc = await fetch(`${url}/?sort=title&dir=desc`, {
      headers: { Cookie: alice.cookie },
    });
    const sortedDescHtml = await sortedDesc.text();
    const sortedDescMain = sortedDescHtml.slice(sortedDescHtml.indexOf("<main"));
    assert.ok(
      sortedDescMain.indexOf("Beta Shared Session") < sortedDescMain.indexOf("Alpha Bob Session"),
      "expected Beta before Alpha in title desc sort",
    );
  } finally {
    await server.stop();
    await sessions.dispose();
    await identity.dispose();
  }
});
