import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";

export interface BrowserJourneyTarget {
  readonly url: string;
  readonly context: BrowserContext;
  readonly page: Page;
}

export async function signInAsStandin(
  page: Page,
  url: string,
  account = "1001",
): Promise<void> {
  await page.goto(`${url}/login`, { waitUntil: "domcontentloaded" });
  const selected = await page.request.post(`${url}/__test/account`, { data: { account } });
  assert.equal(selected.status(), 200);
  await Promise.all([
    page.waitForURL((u) => new URL(u).pathname === "/"),
    page.click("[data-github-signin]"),
  ]);
}

export async function runAdmissionAndLoginJourney(
  target: BrowserJourneyTarget,
): Promise<void> {
  const { url, page, context } = target;

  // Unauthenticated visit to / redirects to /login
  await page.goto(url, { waitUntil: "domcontentloaded" });
  assert.equal(new URL(page.url()).pathname, "/login");

  // Pre-stylesheet inline theme bootstrap on /login
  const loginHead = await page.evaluate(() => {
    const headChildren = [...document.head.children];
    const scriptIdx = headChildren.findIndex(
      (el) => el.tagName === "SCRIPT" && (el.textContent ?? "").includes("archon-lite-theme"),
    );
    const cssIdx = headChildren.findIndex(
      (el) => el.tagName === "LINK" && el.getAttribute("href") === "/assets/styles.css",
    );
    return { scriptIdx, cssIdx, theme: document.documentElement.dataset.theme };
  });
  assert.ok(loginHead.scriptIdx >= 0, "inline theme script must exist on /login");
  assert.ok(loginHead.cssIdx > loginHead.scriptIdx, "inline theme script must precede CSS on /login");
  assert.ok(loginHead.theme === "light" || loginHead.theme === "dark");

  // Unadmitted outsider sees ONLY "not admitted" even with spare capacity (1/2)
  assert.equal((await page.request.post(`${url}/__test/account`, { data: { account: "9001" } })).status(), 200);
  await page.click("[data-github-signin]");
  await page.locator("[data-device-error]").waitFor({ state: "visible" });
  const deniedText = (await page.locator("[data-device-error]").textContent())?.trim();
  assert.equal(deniedText, "not admitted");
  assert.equal(await page.locator("[data-session-list]").count(), 0);
  assert.equal(await page.locator("[data-new-session-form]").count(), 0);

  // Admitted owner signs in and lands on Home with footer avatar menu
  await signInAsStandin(page, url, "1001");
  assert.equal(await page.locator("#new-session-heading").textContent(), "Sessions");
  assert.equal(await page.locator("[data-current-login]").textContent(), "alice");

  // Cross-tab theme sync on authenticated pages
  const tab2 = await context.newPage();
  try {
    await tab2.goto(url, { waitUntil: "domcontentloaded" });
    await page.locator("[data-avatar-menu] summary").click();
    await page.click('[data-theme-option="dark"]');
    await tab2.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  } finally {
    await tab2.close();
  }

  // CSRF-protected Sign out ends this browser session
  if (!await page.locator("[data-logout-button]").isVisible()) await page.locator("[data-avatar-menu] summary").click();
  await Promise.all([
    page.waitForURL((u) => new URL(u).pathname === "/login"),
    page.click("[data-logout-button]"),
  ]);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  assert.equal(new URL(page.url()).pathname, "/login");

  // Sign back in as admitted owner for subsequent journeys
  await signInAsStandin(page, url, "1001");
}

export async function runDisconnectDurabilityJourney(
  target: BrowserJourneyTarget,
): Promise<{ sessionId: string; sessionUrl: string }> {
  const { url, context, page } = target;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.fill("#session-title", "Disconnect Durability");
  await Promise.all([
    page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    page.click('[data-new-session-form] button[type="submit"]'),
  ]);

  const sessionUrl = page.url();
  const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
  assert.ok(match && match[1], `Expected session URL, got ${sessionUrl}`);
  const sessionId = match[1];

  // Submit slow-stream prompt, confirm it starts running, then close the tab to disconnect SSE
  await page.fill("#prompt-input", "[fixture:slow-stream] finish while disconnected");
  await page.click(".composer-submit");

  await page.waitForFunction(() => {
    const badge = document.querySelector("[data-run-badge]");
    return badge !== null && (badge.textContent?.trim() === "running" || badge.textContent?.trim() === "queued");
  });

  // Disconnect by closing the tab while the run is in progress
  const reopened = await context.newPage();
  await page.close();

  // Wait long enough for the slow stream (6 chunks * 90ms) to finish on the server
  await new Promise((r) => setTimeout(r, 900));

  await reopened.goto(sessionUrl, { waitUntil: "domcontentloaded" });
  await reopened.waitForFunction(() => {
    const badge = document.querySelector("[data-run-badge]");
    return badge?.textContent?.trim() === "finished";
  });

  const bodyText = (await reopened.locator(".message--assistant .message-body").first().textContent()) ?? "";
  assert.match(bodyText, /Chunk 1 complete\./);
  assert.match(bodyText, /Chunk 4 complete\./);
  assert.equal(await reopened.locator(".message--assistant").count(), 1);

  await reopened.close();
  return { sessionId, sessionUrl };
}

export async function runWaitingAnswerAndConflictJourney(
  target: BrowserJourneyTarget,
): Promise<{ sessionId: string; sessionUrl: string }> {
  const { url, context } = target;
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.fill("#session-title", "Waiting & Answer");
    await Promise.all([
      page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
      page.click('[data-new-session-form] button[type="submit"]'),
    ]);

    const sessionUrl = page.url();
    const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
    assert.ok(match && match[1]);
    const sessionId = match[1];

    // 1. Trigger waiting state, verify question + Stop + Answer form, then answer
    await page.fill("#prompt-input", "[fixture:waiting] configure environment");
    await page.click(".composer-submit");

    await page.waitForFunction(() => {
      const badge = document.querySelector("[data-run-badge]");
      return badge?.textContent?.trim() === "waiting";
    });

    await page.locator("[data-run-question]").first().waitFor({ state: "visible" });
    const questionText = (await page.locator("[data-run-question-text]").first().textContent()) ?? "";
    assert.match(questionText, /Which target environment should this run use\?/);
    await page.locator("[data-stop-run]").first().waitFor({ state: "visible" });

    // Submit answer via UI form
    await page.locator("[data-answer-input]").first().fill("ubuntu-lan");
    await page.locator("[data-answer-submit]").first().click();

    await page.waitForFunction(() => {
      const badge = document.querySelector("[data-run-badge]");
      return badge?.textContent?.trim() === "finished";
    });

    const answeredText = (await page.locator(".message--assistant .message-body").first().textContent()) ?? "";
    assert.match(answeredText, /Using target environment:\s*ubuntu-lan/);
    assert.equal(await page.locator("[data-run-question]").first().isVisible(), false);

    // 2. Visible stale-action conflict:
    // Submit a second waiting run, open a stale tab with SSE blocked so it keeps the waiting Answer form,
    // stop the run in the active tab, then submit the stale Answer form and verify 409 alert appears without duplicating turns.
    await page.fill("#prompt-input", "[fixture:waiting] stale conflict check");
    await page.click(".composer-submit");

    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 2 && badges[1]?.textContent?.trim() === "waiting";
    });

    const staleTab = await context.newPage();
    try {
      await staleTab.route("**/events", (route) => route.abort());
      await staleTab.goto(sessionUrl, { waitUntil: "domcontentloaded" });
      await staleTab.locator("[data-run-question]").nth(1).waitFor({ state: "visible" });

      // Stop run 2 from the primary tab
      await page.locator("[data-stop-run]").first().click();
      await page.waitForFunction(() => {
        const badges = [...document.querySelectorAll("[data-run-badge]")];
        return badges[1]?.textContent?.trim() === "stopped";
      });

      // Now submit stale Answer from staleTab -> must surface visible 409 conflict without duplicating turns
      await staleTab.locator("[data-answer-input]").nth(1).fill("too-late");
      await staleTab.locator("[data-answer-submit]").nth(1).click();

      const conflictAlert = staleTab.locator("[data-run-error]").nth(1);
      await conflictAlert.waitFor({ state: "visible" });
      const conflictText = (await conflictAlert.textContent()) ?? "";
      assert.match(conflictText, /cannot answer|stopped/i);
      assert.equal(await staleTab.locator(".message--assistant").count(), 2);
    } finally {
      await staleTab.close();
    }

    return { sessionId, sessionUrl };
  } finally {
    await page.close();
  }
}

export async function runStopFifoAndResumeJourney(
  target: BrowserJourneyTarget,
): Promise<{ sessionId: string; sessionUrl: string }> {
  const { url, context } = target;
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.fill("#session-title", "Stop FIFO & Resume");
    await Promise.all([
      page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
      page.click('[data-new-session-form] button[type="submit"]'),
    ]);

    const sessionUrl = page.url();
    const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
    assert.ok(match && match[1]);
    const sessionId = match[1];

    // Submit slow run 1 and queued run 2
    await page.fill("#prompt-input", "[fixture:slow-stream] stoppable task");
    await page.click(".composer-submit");

    await page.waitForFunction(() => {
      const badge = document.querySelector("[data-run-badge]");
      return badge?.textContent?.trim() === "running";
    });

    await page.fill("#prompt-input", "Queued FIFO task after stop");
    await page.click(".composer-submit");

    // Click Stop on run 1
    await page.locator("[data-stop-run]").first().click();

    // Run 1 becomes stopped (with Resume button), and Run 2 finishes via FIFO
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return (
        badges.length === 2 &&
        badges[0]?.textContent?.trim() === "stopped" &&
        badges[1]?.textContent?.trim() === "finished"
      );
    });

    await page.locator("[data-resume-run]").first().waitFor({ state: "visible" });
    const run2Text = (await page.locator(".message--assistant .message-body").nth(1).textContent()) ?? "";
    assert.match(run2Text, /Queued FIFO task after stop/);

    // Click Resume on run 1 -> finishes cleanly
    await page.locator("[data-resume-run]").first().click();
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges[0]?.textContent?.trim() === "finished";
    });

    const run1Text = (await page.locator(".message--assistant .message-body").first().textContent()) ?? "";
    assert.match(run1Text, /Chunk 4 complete\./);

    return { sessionId, sessionUrl };
  } finally {
    await page.close();
  }
}

/**
 * Multi-user M-06 journey using two isolated browser contexts (Alice 1001 and Bob 1002):
 * - Alice creates a session (303) and starts a waiting run.
 * - Bob opens the shared session, sees live history + locked composer + read-only waiting notice (no Stop/Answer controls on Alice's run).
 * - Bob clicks Claim turn -> live SSE updates both browsers (Bob unlocks, Alice locks).
 * - Bob submits a prompt -> streams live to both Alice and Bob, adds Bob to participants.
 * - Alice (without holding the turn) answers her waiting run -> finishes live in both browsers.
 * - Bookmarkable Home filters (creator + participant=me) and sort order survive reload.
 */
export async function runAuthoredMultiUserJourney(params: {
  url: string;
  alicePage: Page;
  bobPage: Page;
}): Promise<void> {
  const { url, alicePage, bobPage } = params;

  await signInAsStandin(alicePage, url, "1001");
  await signInAsStandin(bobPage, url, "1002");

  // 1. Alice creates a shared session via 303 form submit
  await alicePage.goto(url, { waitUntil: "domcontentloaded" });
  await alicePage.fill("#session-title", "Shared Release");
  await Promise.all([
    alicePage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    alicePage.click('[data-new-session-form] button[type="submit"]'),
  ]);
  const sessionUrl = alicePage.url();

  // Alice starts a waiting run
  await alicePage.fill("#prompt-input", "[fixture:waiting] release target");
  await alicePage.click(".composer-submit");
  await alicePage.waitForFunction(() => {
    const badge = document.querySelector("[data-run-badge]");
    return badge?.textContent?.trim() === "waiting";
  });

  // 2. Bob opens the shared session -> sees history, locked composer, and read-only waiting notice
  await bobPage.goto(sessionUrl, { waitUntil: "domcontentloaded" });
  assert.equal(await bobPage.locator("[data-turn-holder-login]").textContent(), "alice");
  assert.equal(await bobPage.locator("#prompt-input").isDisabled(), true);
  assert.equal(await bobPage.locator("[data-turn-lock-notice]").isVisible(), true);
  assert.equal(await bobPage.locator('[data-run-action="answer"]').count(), 0, "Bob must not see Answer form on Alice's run");
  assert.equal(await bobPage.locator('[data-run-action="stop"]').count(), 0, "Bob must not see Stop button on Alice's run");
  assert.match((await bobPage.locator(".run-question-readonly").textContent()) ?? "", /Waiting for alice to answer/);

  // 3. Bob clicks Claim turn -> live SSE updates both Bob and Alice
  await bobPage.click("[data-claim-turn-button]");
  await bobPage.waitForFunction(() => {
    const input = document.querySelector("#prompt-input") as HTMLTextAreaElement | null;
    return input !== null && !input.disabled;
  });
  assert.equal(await bobPage.locator("[data-turn-holder-login]").textContent(), "bob");

  // Alice's open tab must reflect Bob as turn holder and lock Alice's composer via live SSE
  await alicePage.waitForFunction(() => {
    const holder = document.querySelector("[data-turn-holder-login]")?.textContent?.trim();
    const input = document.querySelector("#prompt-input") as HTMLTextAreaElement | null;
    return holder === "bob" && input !== null && input.disabled;
  });

  // 4. Bob submits a prompt -> streams live to both browsers
  await bobPage.fill("#prompt-input", "Bob follow-up prompt");
  await bobPage.click(".composer-submit");
  await bobPage.waitForFunction(() => {
    const badges = [...document.querySelectorAll("[data-run-badge]")];
    return badges.length === 2 && badges[1]?.textContent?.trim() === "queued";
  });
  assert.equal(await alicePage.locator('[data-run-action="answer"]').count(), 1);
  await alicePage.fill("[data-answer-input]", "staging");
  await alicePage.click('[data-run-action="answer"] button[type="submit"]');

  await Promise.all([
    bobPage.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 2 && badges[1]?.textContent?.trim() === "finished";
    }),
    alicePage.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 2 && badges[1]?.textContent?.trim() === "finished";
    }),
  ]);

  await Promise.all([
    alicePage.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges[0]?.textContent?.trim() === "finished";
    }),
    bobPage.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges[0]?.textContent?.trim() === "finished";
    }),
  ]);

  // 6. Bob creates a second session to verify bookmarkable Home filters & sort order
  await bobPage.goto(url, { waitUntil: "domcontentloaded" });
  await bobPage.fill("#session-title", "Alpha Ops");
  await Promise.all([
    bobPage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    bobPage.click('[data-new-session-form] button[type="submit"]'),
  ]);

  // Bookmarked combined filter: creator=1001 & participant=me (as Bob) -> only Shared Release
  await bobPage.goto(`${url}/?creator=1001&participant=me`, { waitUntil: "domcontentloaded" });
  const filteredTitles = await bobPage.locator("[data-session-list] .session-row-title").allTextContents();
  assert.deepEqual(filteredTitles, ["Shared Release"]);
  const participantLogins = await bobPage
    .locator("[data-session-list] .participant-login")
    .allTextContents();
  assert.deepEqual(participantLogins, ["alice", "bob"]);

  // Reloading bookmarked filter URL preserves exact filtered result
  await bobPage.reload({ waitUntil: "domcontentloaded" });
  assert.deepEqual(
    await bobPage.locator("[data-session-list] .session-row-title").allTextContents(),
    ["Shared Release"],
  );

  // Bookmarked sort URL: sort=title&dir=asc -> Alpha Ops before Shared Release
  await bobPage.goto(`${url}/?sort=title&dir=asc`, { waitUntil: "domcontentloaded" });
  assert.deepEqual(
    await bobPage.locator("[data-session-list] .session-row-title").allTextContents(),
    ["Alpha Ops", "Shared Release"],
  );
}

export interface AliceDecisionJourneyResult {
  readonly earlierSessionId: string;
  readonly workflowSessionId: string;
  readonly workflowSessionUrl: string;
}

/**
 * Shared v0.4 / v1.0 §6 journey:
 * 1. Alice records an earlier architecture decision in a prior session.
 * 2. Bob writes a competing shared memory entry in another session.
 * 3. Alice runs [fixture:tool-workflow] to search & read the earlier decision,
 *    record & read it in shared Memory, query Alice's memory entries without a text term
 *    despite Bob's competing row, and retry an attributed agent note with zero duplicates
 *    and zero extra runs (verified both live over SSE and on reload).
 * 4. Alice exercises fail-closed split-delta and prompt redaction ([REDACTED], zero raw secrets).
 */
export async function runAliceDecisionAndRedactionJourney(options: {
  url: string;
  alicePage: Page;
  bobPage: Page;
}): Promise<AliceDecisionJourneyResult> {
  const { url, alicePage, bobPage } = options;

  // 1. Alice signs in and creates an earlier decision session
  await signInAsStandin(alicePage, url, "1001");
  await alicePage.goto(url, { waitUntil: "domcontentloaded" });
  await alicePage.fill("#session-title", "Database Pooling Architecture");
  await Promise.all([
    alicePage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    alicePage.click('[data-new-session-form] button[type="submit"]'),
  ]);
  const earlierMatch = /\/sessions\/([0-9a-f-]+)$/i.exec(alicePage.url());
  assert.ok(earlierMatch && earlierMatch[1]);
  const earlierSessionId = earlierMatch[1];

  await alicePage.fill(
    "#prompt-input",
    "Architecture decision: use pg Pool with max 10 connections per host.",
  );
  await alicePage.click(".composer-submit");
  await alicePage.waitForFunction(() => {
    const badges = [...document.querySelectorAll("[data-run-badge]")];
    return badges.length === 1 && badges[0]?.textContent?.trim() === "finished";
  });

  // 2. Bob signs in and writes a competing shared memory entry
  await signInAsStandin(bobPage, url, "1002");
  await bobPage.goto(url, { waitUntil: "domcontentloaded" });
  await bobPage.fill("#session-title", "Bob Competing Memory Session");
  await Promise.all([
    bobPage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    bobPage.click('[data-new-session-form] button[type="submit"]'),
  ]);
  await bobPage.fill(
    "#prompt-input",
    '[fixture:tool-workflow] query="Bob-only-topic" title="Bob Competing Decision"',
  );
  await bobPage.click(".composer-submit");
  await bobPage.waitForFunction(() => {
    const badges = [...document.querySelectorAll("[data-run-badge]")];
    return badges.length === 1 && badges[0]?.textContent?.trim() === "finished";
  });

  // 3. Alice opens a new session and runs [fixture:tool-workflow]
  await alicePage.goto(url, { waitUntil: "domcontentloaded" });
  await alicePage.fill("#session-title", "Alice v1.0 §6 Decision Workflow");
  await Promise.all([
    alicePage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    alicePage.click('[data-new-session-form] button[type="submit"]'),
  ]);
  const workflowSessionUrl = alicePage.url();
  const wfMatch = /\/sessions\/([0-9a-f-]+)$/i.exec(workflowSessionUrl);
  assert.ok(wfMatch && wfMatch[1]);
  const workflowSessionId = wfMatch[1];

  await alicePage.fill(
    "#prompt-input",
    '[fixture:tool-workflow] query="pg Pool" title="Alice Pooling Decision"',
  );
  await alicePage.click(".composer-submit");

  await alicePage.waitForFunction(() => {
    const badges = [...document.querySelectorAll("[data-run-badge]")];
    const notes = [...document.querySelectorAll('.message--agent-note[data-turn-kind="agent_note"]')];
    return (
      badges.length === 1 &&
      badges[0]?.textContent?.trim() === "finished" &&
      notes.length === 1
    );
  });

  const assertWorkflowRendered = async (phase: string): Promise<void> => {
    const noteCount = await alicePage
      .locator('.message--agent-note[data-turn-kind="agent_note"]')
      .count();
    assert.equal(noteCount, 1, `${phase}: expected exactly 1 deduplicated agent note`);

    const runCount = await alicePage.locator("[data-run-badge]").count();
    assert.equal(runCount, 1, `${phase}: agent note retry must not create a new run`);

    const noteRoleText =
      (await alicePage.locator(".message--agent-note .message-role").first().textContent()) ?? "";
    assert.match(noteRoleText, /Agent note/i, `${phase}: distinct Agent note badge`);
    assert.match(noteRoleText, /@alice/, `${phase}: attributed on behalf of @alice`);

    const noteBodyText =
      (await alicePage.locator(".message--agent-note .message-body").first().textContent()) ?? "";
    assert.match(noteBodyText, /Database Pooling Architecture/, `${phase}: note references earlier decision`);

    const assistantText =
      (await alicePage.locator(".message--assistant .message-body").first().textContent()) ?? "";
    assert.match(assistantText, /Database Pooling Architecture/, `${phase}: found earlier decision`);
    assert.match(
      assistantText,
      /Author memory query \(no text term\): 1 entry for 1001/,
      `${phase}: Alice memory query returns only Alice's entry despite Bob's competing row`,
    );
    assert.match(
      assistantText,
      /Agent note retry deduplicated: true/,
      `${phase}: retry deduplication confirmed`,
    );
  };

  await assertWorkflowRendered("live SSE");
  await alicePage.reload({ waitUntil: "domcontentloaded" });
  await assertWorkflowRendered("server-rendered reload");

  // 4. Fail-closed redaction across prompt + split-delta SSE streaming + reload
  await alicePage.fill(
    "#prompt-input",
    "[fixture:split-secret] check prompt secret ghp_abcdefghijklmnopqrstuvwxyz1234567890",
  );
  await alicePage.click(".composer-submit");

  await alicePage.waitForFunction(() => {
    const badges = [...document.querySelectorAll("[data-run-badge]")];
    return badges.length === 2 && badges[1]?.textContent?.trim() === "finished";
  });

  const assertRedacted = async (phase: string): Promise<void> => {
    const domText = (await alicePage.locator("[data-messages]").textContent()) ?? "";
    assert.match(domText, /\[REDACTED\]/, `${phase}: expected [REDACTED] marker`);
    assert.equal(domText.includes("ghp_"), false, `${phase}: raw GitHub token must never appear`);
    assert.equal(
      domText.includes("supersecretpass"),
      false,
      `${phase}: split DB password must never appear`,
    );
    assert.equal(
      domText.includes("postgres://admin:"),
      false,
      `${phase}: credentialed DB URL must never appear`,
    );
  };

  await assertRedacted("live split-delta SSE");
  await alicePage.reload({ waitUntil: "domcontentloaded" });
  await assertRedacted("reloaded DOM");

  return {
    earlierSessionId,
    workflowSessionId,
    workflowSessionUrl,
  };
}

export interface BobWorkspaceJourneyResult {
  readonly sessionId: string;
  readonly sessionUrl: string;
  readonly runId: string;
}

export async function runBobWorkspaceSurvivesStopAndResumeJourney(params: {
  readonly url: string;
  readonly bobPage: Page;
  readonly sleepCmd: "sleep" | "node";
  readonly testCmd: "test-file" | "node";
  readonly editPath?: string;
  readonly editContent?: string;
  readonly onWhileRunning?: (info: {
    readonly sessionId: string;
    readonly sessionUrl: string;
    readonly runId: string;
  }) => Promise<void>;
  readonly onAfterStoppedBeforeResume?: (info: {
    readonly sessionId: string;
    readonly sessionUrl: string;
    readonly runId: string;
    readonly bobPage: Page;
  }) => Promise<Page | void>;
}): Promise<BobWorkspaceJourneyResult> {
  const { url, sleepCmd, testCmd } = params;
  let { bobPage } = params;
  const editPath = params.editPath ?? "notes/bob-edit.txt";
  const editContent = params.editContent ?? "bob-surviving-edit-v1";

  await signInAsStandin(bobPage, url, "1002");
  await bobPage.goto(url, { waitUntil: "domcontentloaded" });
  await bobPage.fill("#session-title", "Bob Workspace Persistence");
  await Promise.all([
    bobPage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    bobPage.click('[data-new-session-form] button[type="submit"]'),
  ]);

  const sessionUrl = bobPage.url();
  const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
  assert.ok(match && match[1], `expected session ID in ${sessionUrl}`);
  const sessionId = match[1];

  // Submit Bob's interruptible workspace prompt: writes edit then starts a long container command.
  const prompt = `[fixture:workspace-interruptible] path="${editPath}" content="${editContent}" sleepCmd="${sleepCmd}" testCmd="${testCmd}"`;
  await bobPage.fill("#prompt-input", prompt);
  await bobPage.click(".composer-submit");

  // Wait until the edit is written and the interruptible container command is running.
  await bobPage.waitForFunction(
    () => {
      const badge = document.querySelector("[data-run-badge]");
      const body = document.querySelector(".message--assistant .message-body");
      return (
        badge?.textContent?.trim() === "running" &&
        (body?.textContent ?? "").includes("Starting interruptible command")
      );
    },
    undefined,
    { timeout: 15_000 },
  );

  const runId = await bobPage.locator("[data-run-badge]").first().getAttribute("data-run-badge");
  assert.ok(runId && runId.length > 0, "expected data-run-badge attribute with runId");

  if (params.onWhileRunning) {
    await params.onWhileRunning({ sessionId, sessionUrl, runId });
  }

  // Bob clicks Stop -> aborts container and removes it.
  await bobPage.locator(`[data-stop-run="${runId}"]`).click();
  await bobPage.waitForFunction(
    (id) => {
      const badge = document.querySelector(`[data-run-badge="${id}"]`);
      return badge?.textContent?.trim() === "stopped";
    },
    runId,
    { timeout: 15_000 },
  );

  if (params.onAfterStoppedBeforeResume) {
    const replacementPage = await params.onAfterStoppedBeforeResume({
      sessionId,
      sessionUrl,
      runId,
      bobPage,
    });
    if (replacementPage) {
      bobPage = replacementPage;
    }
  }

  // Bob clicks Resume -> fresh container verifies surviving edit WITHOUT rewriting.
  await bobPage.locator(`[data-resume-run="${runId}"]`).waitFor({ state: "visible", timeout: 15_000 });
  await bobPage.locator(`[data-resume-run="${runId}"]`).click();

  try {
    await bobPage.waitForFunction(
      (id) => {
        const badge = document.querySelector(`[data-run-badge="${id}"]`);
        const text = badge?.textContent?.trim();
        const body = document.querySelector(".message--assistant .message-body")?.textContent ?? "";
        return (
          text === "finished" ||
          text === "failed" ||
          text === "blocked" ||
          (body.includes("Resumed without rewriting") && body.includes("(exit 0)"))
        );
      },
      runId,
      { timeout: 25_000 },
    );
  } catch (err) {
    const diag = await bobPage.evaluate((id) => ({
      badge: document.querySelector(`[data-run-badge="${id}"]`)?.textContent?.trim(),
      error: document.querySelector(`[data-run-error="${id}"]`)?.textContent?.trim(),
      body: document.querySelector(".message--assistant .message-body")?.textContent?.trim(),
      formError: document.querySelector("[data-form-error]")?.textContent?.trim(),
    }), runId);
    throw new Error(`Timed out waiting for resumed run ${runId}: ${JSON.stringify(diag)}`, { cause: err });
  }
  const liveStatus = (await bobPage.locator(`[data-run-badge="${runId}"]`).textContent())?.trim();
  const liveErr = (await bobPage.locator(`[data-run-error="${runId}"]`).textContent())?.trim() ?? "";
  assert.notEqual(liveStatus, "failed", `resumed run failed: ${liveErr}`);
  assert.notEqual(liveStatus, "blocked", `resumed run blocked: ${liveErr}`);

  const assertResumedOutput = async (phase: string): Promise<void> => {
    const bodyText =
      (await bobPage.locator(".message--assistant .message-body").first().textContent()) ?? "";
    assert.match(bodyText, /Resumed without rewriting/, `${phase}: must not rewrite edit on resume`);
    assert.match(bodyText, /Verified .* in fresh container c3-dev-/, `${phase}: must run in fresh c3-dev-* container`);
    assert.match(bodyText, /exit 0/, `${phase}: verification test must exit 0`);
    assert.match(bodyText, /bob-surviving-edit-v1/, `${phase}: surviving edit content must be verified`);
    assert.match(bodyText, /\[REDACTED\]/, `${phase}: secret in container stdout must be redacted`);
    assert.equal(bodyText.includes("ghp_9999888877776666"), false, `${phase}: raw secret must never appear in UI`);
  };

  await assertResumedOutput("live SSE after Resume");
  await bobPage.reload({ waitUntil: "domcontentloaded" });
  assert.equal(
    (await bobPage.locator(`[data-run-badge="${runId}"]`).textContent())?.trim(),
    "finished",
  );
  await assertResumedOutput("reloaded DOM after Resume");

  return { sessionId, sessionUrl, runId };
}

export async function runWorkspaceStartupFailureJourney(params: {
  readonly url: string;
  readonly bobPage: Page;
}): Promise<{ readonly sessionId: string; readonly runId: string }> {
  const { url, bobPage } = params;

  await signInAsStandin(bobPage, url, "1002");
  await bobPage.goto(url, { waitUntil: "domcontentloaded" });
  await bobPage.fill("#session-title", "DevContainer Startup Failure");
  await Promise.all([
    bobPage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    bobPage.click('[data-new-session-form] button[type="submit"]'),
  ]);

  const sessionUrl = bobPage.url();
  const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
  assert.ok(match && match[1]);
  const sessionId = match[1];

  await bobPage.fill("#prompt-input", "[fixture:workspace-startup-fail] run isolated build");
  await bobPage.click(".composer-submit");

  await bobPage.waitForFunction(
    () => {
      const badge = document.querySelector("[data-run-badge]");
      return badge?.textContent?.trim() === "blocked";
    },
    undefined,
    { timeout: 20_000 },
  );

  const runId = await bobPage.locator("[data-run-badge]").first().getAttribute("data-run-badge");
  assert.ok(runId && runId.length > 0);

  const assertBlockedGuidance = async (phase: string): Promise<void> => {
    assert.equal(
      (await bobPage.locator(`[data-run-badge="${runId}"]`).textContent())?.trim(),
      "blocked",
      `${phase}: run must be blocked`,
    );
    const errorText = (await bobPage.locator(`[data-run-error="${runId}"]`).textContent()) ?? "";
    assert.match(errorText, /Dev container|startup|Docker/i, `${phase}: blocked guidance must explain container failure`);
    assert.match(errorText, /Next action:/i, `${phase}: blocked guidance must include safe next action`);
  };

  await assertBlockedGuidance("live SSE blocked");
  await bobPage.reload({ waitUntil: "domcontentloaded" });
  await assertBlockedGuidance("reloaded DOM blocked");

  return { sessionId, runId };
}

export async function runPrLifecycleAndDropdownJourney(params: {
  readonly url: string;
  readonly alicePage: Page;
  readonly bobContext: BrowserContext;
  readonly bobPage: Page;
}): Promise<{ readonly sessionId: string; readonly sessionUrl: string }> {
  const { url, alicePage, bobContext, bobPage } = params;

  await signInAsStandin(alicePage, url, "1001");
  await signInAsStandin(bobPage, url, "1002");

  // Alice creates a session
  await alicePage.goto(url, { waitUntil: "domcontentloaded" });
  await alicePage.fill("#session-title", "M13 Shared PR Session");
  await Promise.all([
    alicePage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    alicePage.click('[data-new-session-form] button[type="submit"]'),
  ]);
  const sessionUrl = alicePage.url();
  const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
  assert.ok(match && match[1]);
  const sessionId = match[1];

  // 0 PRs hides the PRs dropdown
  assert.equal(await alicePage.locator("[data-pr-dropdown]").isHidden(), true);

  // Bob keeps Home open with a URL filter (?sort=updated) and opens a second tab for the session
  await bobPage.goto(`${url}/?sort=updated`, { waitUntil: "domcontentloaded" });
  const bobSessionPage = await bobContext.newPage();
  try {
    await bobSessionPage.goto(sessionUrl, { waitUntil: "domcontentloaded" });

    const submitPrPrompt = async (branch: string, title: string, sha: string, stopAfterOpen: boolean): Promise<void> => {
      await alicePage.fill(
        "#prompt-input",
        `[fixture:pr-workflow] repo="acme/e2e" branch="${branch}" title="${title}" sha="${sha}"`,
      );
      await alicePage.click(".composer-submit");
      await alicePage.waitForFunction(
        (expectedTitle) => {
          const items = [...document.querySelectorAll("[data-pr-item]")];
          return items.some((el) => (el.textContent ?? "").includes(expectedTitle));
        },
        title,
        { timeout: 15_000 },
      );
      if (stopAfterOpen) {
        const stopBtn = alicePage.locator("[data-stop-run]:not([hidden])").last();
        if ((await stopBtn.count()) > 0) {
          await stopBtn.click();
          await alicePage.waitForFunction(
            () => {
              const badges = [...document.querySelectorAll("[data-run-badge]")];
              const last = badges[badges.length - 1];
              return last?.textContent?.trim() === "stopped";
            },
            undefined,
            { timeout: 10_000 },
          );
        }
      }
    };

    // Open 3 PRs in this session
    await submitPrPrompt("feat/e2e-pr-1", "First E2E PR", "1111111111111111111111111111111111111111", true);
    await submitPrPrompt("feat/e2e-pr-2", "Second E2E PR", "2222222222222222222222222222222222222222", true);
    await submitPrPrompt("feat/e2e-pr-3", "Third E2E PR", "3333333333333333333333333333333333333333", false);

    // Wait for run 3 to be waiting on PR review/CI (no Answer form!)
    await alicePage.waitForFunction(
      () => {
        const badges = [...document.querySelectorAll("[data-run-badge]")];
        const last = badges[badges.length - 1];
        return last?.textContent?.trim() === "waiting";
      },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(await alicePage.locator("[data-answer-form]:visible").count(), 0, "PR-waiting run must not show Answer form");
    await alicePage.locator("[data-run-pr-waiting]").last().waitFor({ state: "visible" });

    // Both Alice and Bob see PRs (3) live in session header
    for (const p of [alicePage, bobSessionPage]) {
      await p.waitForFunction(
        () => document.querySelector("[data-pr-dropdown-label]")?.textContent?.trim() === "PRs (3)",
        undefined,
        { timeout: 15_000 },
      );
      await p.locator("[data-pr-dropdown-trigger]").click();
      const items = p.locator("[data-pr-list] [data-pr-item]");
      assert.equal(await items.count(), 3);
      const listText = (await p.locator("[data-pr-list]").textContent()) ?? "";
      assert.match(listText, /acme\/e2e#1/);
      assert.match(listText, /acme\/e2e#2/);
      assert.match(listText, /acme\/e2e#3/);
      assert.match(listText, /CI:\s*(pending|passing|failing|none)/i);
      assert.match(listText, /by\s+\S+/i);
      const links = p.locator("[data-pr-list] a[data-pr-link]");
      assert.equal(await links.count(), 3);
      for (let i = 0; i < 3; i += 1) {
        assert.equal((await links.nth(i).textContent())?.trim(), "Open");
        assert.equal(await links.nth(i).getAttribute("target"), "_blank");
        assert.equal(await links.nth(i).getAttribute("rel"), "noopener noreferrer");
      }
    }

    // Bob's filtered Home tab updated live with PR marks while preserving ?sort=updated
    try {
      await bobPage.waitForFunction(
        (sid) => {
          const row = document.querySelector(`[data-session-row="${sid}"] [data-session-pr-marks]`);
          return row !== null && (row.textContent ?? "").includes("#3");
        },
        sessionId,
        { timeout: 15_000 },
      );
    } catch (err) {
      const diag = await bobPage.evaluate((sid) => ({
        url: location.href,
        hasHomeStream: Boolean(document.querySelector("[data-home-stream]")),
        rowHtml: document.querySelector(`[data-session-row="${sid}"]`)?.innerHTML ?? null,
        allRows: [...document.querySelectorAll("[data-session-row]")].map((r) => r.getAttribute("data-session-row")),
      }), sessionId);
      throw new Error(`Bob Home PR marks timeout: ${JSON.stringify(diag)}`, { cause: err });
    }
    assert.equal(new URL(bobPage.url()).searchParams.get("sort"), "updated");

    // Drive 3 automatic repairs + 4th failure -> blocked on PR #3 via stand-in endpoint
    const triggerPrState = async (status: "ci_failed" | "changes_requested", feedback: string) => {
      const ok = await alicePage.evaluate(
        async (payload) => {
          const res = await fetch("/standin/github/pr-state", {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(payload),
          });
          return res.ok;
        },
        {
          repo: "acme/e2e",
          prNumber: 3,
          status,
          checksPassed: status !== "ci_failed",
          reviewsApproved: false,
          unresolvedReviewThreads: status === "changes_requested" ? 1 : 0,
          feedbackSummary: feedback,
        },
      );
      assert.equal(ok, true, "stand-in PR state update must succeed");
    };

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const status = attempt % 2 === 1 ? "ci_failed" : "changes_requested";
      await triggerPrState(status, `Failure attempt ${attempt}`);
      if (attempt < 4) {
        await alicePage.waitForFunction(
          (expectedAttempt) => {
            const bodies = [...document.querySelectorAll(".message--assistant .message-body")];
            return bodies.some((el) =>
              (el.textContent ?? "").includes(`Applied automatic repair #${expectedAttempt}`),
            );
          },
          attempt,
          { timeout: 15_000 },
        );
        // Wait for PR #3 to return to open before triggering the next failure
        await alicePage.waitForFunction(
          () => {
            const items = [...document.querySelectorAll("[data-pr-item]")];
            const pr3 = items.find((el) => (el.textContent ?? "").includes("Third E2E PR"));
            return pr3?.getAttribute("data-pr-status") === "open";
          },
          undefined,
          { timeout: 10_000 },
        );
      }
    }

    // 4th failure transitions run 3 to blocked with actionable guidance and red worst-state dot on PRs (3)
    await alicePage.waitForFunction(
      () => {
        const badges = [...document.querySelectorAll("[data-run-badge]")];
        const last = badges[badges.length - 1];
        return last?.textContent?.trim() === "blocked";
      },
      undefined,
      { timeout: 15_000 },
    );

    const blockedErr = (await alicePage.locator("[data-run-error]").last().textContent()) ?? "";
    assert.match(blockedErr, /Automatic PR repair budget exhausted \(3\/3 attempts used\)/);

    for (const p of [alicePage, bobSessionPage]) {
      await p.waitForFunction(
        () => document.querySelector("[data-pr-worst-dot]")?.getAttribute("data-pr-dot-color") === "red",
        undefined,
        { timeout: 10_000 },
      );
    }

    // Bob's filtered Home tab reflects #3 changes_requested live
    await bobPage.waitForFunction(
      (sid) => {
        const row = document.querySelector(`[data-session-row="${sid}"] [data-session-pr-marks]`);
        return row !== null && (row.textContent ?? "").includes("#3 changes_requested");
      },
      sessionId,
      { timeout: 10_000 },
    );
    assert.equal(new URL(bobPage.url()).searchParams.get("sort"), "updated");
  } finally {
    await bobSessionPage.close();
  }

  return { sessionId, sessionUrl };
}

export async function runFilesPanelAndSafeViewerJourney(params: {
  readonly url: string;
  readonly alicePage: Page;
  readonly bobContext: BrowserContext;
  readonly bobPage: Page;
  readonly probeUrl: string;
  readonly linkTargetUrl: string;
  readonly getProbeHits: () => readonly string[];
}): Promise<{ readonly sessionId: string; readonly sessionUrl: string }> {
  const { url, alicePage, bobContext, bobPage, probeUrl, linkTargetUrl, getProbeHits } = params;

  await signInAsStandin(alicePage, url, "1001");
  await signInAsStandin(bobPage, url, "1002");

  // Alice creates a session and runs the Alice artifact fixture
  await alicePage.goto(url, { waitUntil: "domcontentloaded" });
  await alicePage.fill("#session-title", "M13 Safe Files Session");
  await Promise.all([
    alicePage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    alicePage.click('[data-new-session-form] button[type="submit"]'),
  ]);
  const sessionUrl = alicePage.url();
  const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
  assert.ok(match && match[1]);
  const sessionId = match[1];

  await alicePage.fill(
    "#prompt-input",
    `[fixture:artifacts] set="alice" probeUrl="${probeUrl}" linkTarget="${linkTargetUrl}"`,
  );
  await alicePage.click(".composer-submit");
  await alicePage.waitForFunction(
    () => document.querySelector("[data-run-badge]")?.textContent?.trim() === "finished",
    undefined,
    { timeout: 15_000 },
  );

  // Bob opens the session, claims turn, and runs the Bob colliding artifact fixture
  await bobPage.goto(sessionUrl, { waitUntil: "domcontentloaded" });
  await bobPage.locator("[data-claim-turn-button]").click();
  await bobPage.waitForFunction(
    () => !document.querySelector("#prompt-input")?.hasAttribute("disabled"),
    undefined,
    { timeout: 10_000 },
  );
  await bobPage.fill("#prompt-input", '[fixture:artifacts] set="bob"');
  await bobPage.click(".composer-submit");
  await bobPage.waitForFunction(
    () => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length >= 2 && badges[badges.length - 1]?.textContent?.trim() === "finished";
    },
    undefined,
    { timeout: 15_000 },
  );

  // Open collapsible Files panel and verify merged virtual tree with collision renaming, hover metadata, and unlinked .bin
  await bobPage.locator("[data-files-toggle]").first().click();
  await bobPage.locator("[data-files-panel]").waitFor({ state: "visible" });
  await bobPage.waitForFunction(
    () =>
      document.querySelector('[data-artifact-link="report.md"]') !== null &&
      document.querySelector('[data-artifact-link="report-2.md"]') !== null &&
      document.querySelector('[data-artifact-unlinked="archive.bin"]') !== null,
    undefined,
    { timeout: 10_000 },
  );

  const report1Link = bobPage.locator('[data-artifact-link="report.md"]');
  const report2Link = bobPage.locator('[data-artifact-link="report-2.md"]');
  assert.equal(await report1Link.getAttribute("target"), "_blank");
  assert.equal(await report1Link.getAttribute("rel"), "noopener noreferrer");
  assert.equal(await report1Link.getAttribute("data-artifact-author"), "alice");
  assert.equal(await report2Link.getAttribute("data-artifact-author"), "bob");
  assert.ok(((await report1Link.getAttribute("title")) ?? "").includes("alice"));
  assert.ok(((await report2Link.getAttribute("title")) ?? "").includes("bob"));
  assert.equal(await bobPage.locator('a[data-artifact-link="archive.bin"]').count(), 0);

  // Helper to click a file link and return the opened new tab
  const openArtifactTab = async (virtualPath: string): Promise<Page> => {
    const [tab] = await Promise.all([
      bobContext.waitForEvent("page"),
      bobPage.locator(`[data-artifact-link="${virtualPath}"]`).click(),
    ]);
    await tab.waitForLoadState("domcontentloaded");
    return tab;
  };

  // 1. Markdown viewer: unredacted secret, A-03 safe Markdown, Preview/Code toggle
  const mdTab = await openArtifactTab("report.md");
  try {
    const previewText = (await mdTab.locator('[data-viewer-panel="preview"]').textContent()) ?? "";
    assert.ok(previewText.includes("ghp_ALICEARTIFACTUNREDACTED1234567890AB"));
    const xssFlag = await mdTab.evaluate(() => (window as unknown as Record<string, unknown>).__mdViewerXss);
    assert.equal(xssFlag, undefined, "Markdown viewer must never execute scripts");
    await mdTab.locator('[data-viewer-tab="code"]').click();
    await mdTab.locator('[data-viewer-panel="code"]').waitFor({ state: "visible" });
    const rawCode = (await mdTab.locator('[data-viewer-panel="code"]').textContent()) ?? "";
    assert.ok(rawCode.includes("# Alice Release Report"));
  } finally {
    await mdTab.close();
  }

  // 2. HTML viewer: strict sandbox, zero automatic remote loads, zero script execution, new-tab link with no opener/referrer, Code toggle
  const htmlTab = await openArtifactTab("preview.html");
  try {
    const iframe = htmlTab.locator("[data-html-preview-frame]");
    await iframe.waitFor({ state: "visible" });
    const sandboxAttr = await iframe.getAttribute("sandbox");
    assert.equal(sandboxAttr, "allow-popups allow-popups-to-escape-sandbox");

    // Wait briefly to verify no remote <img>, <link>, <script>, or fetch() fired against probe server
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(getProbeHits(), [], "Sandboxed HTML preview must trigger zero remote requests");
    const escapeFlag = await htmlTab.evaluate(
      () => (window as unknown as Record<string, unknown>).__htmlSandboxEscape,
    );
    assert.equal(escapeFlag, undefined);
    assert.ok(htmlTab.url().includes(`/sessions/${sessionId}/files/preview.html`));

    // Clicking the form submit button inside the sandboxed HTML must be blocked (no allow-forms)
    const frameLocator = htmlTab.frameLocator("[data-html-preview-frame]");
    await frameLocator.locator("#submit-btn").click();
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(getProbeHits(), [], "Sandboxed HTML preview must block form submission");

    // Clicking a link inside the sandboxed HTML opens a new tab with no opener and no referrer
    const [extTab] = await Promise.all([
      bobContext.waitForEvent("page"),
      frameLocator.locator("#ext-link").click(),
    ]);
    try {
      await extTab.waitForLoadState("domcontentloaded");
      const extInfo = await extTab.evaluate(() => ({
        opener: window.opener === null ? "null" : "present",
        referrer: document.referrer,
      }));
      assert.equal(extInfo.opener, "null");
      assert.equal(extInfo.referrer, "");
    } finally {
      await extTab.close();
    }

    // Switch to Code tab
    await htmlTab.locator('[data-viewer-tab="code"]').click();
    await htmlTab.locator('[data-viewer-panel="code"]').waitFor({ state: "visible" });
    const htmlCode = (await htmlTab.locator('[data-viewer-panel="code"]').textContent()) ?? "";
    assert.ok(htmlCode.includes("<!DOCTYPE html>"));
  } finally {
    await htmlTab.close();
  }

  // 3. Code viewer: escaped syntax highlighting
  const codeTab = await openArtifactTab("src/example.ts");
  try {
    assert.ok((await codeTab.locator(".code-viewer .hl-kw").count()) > 0);
    const codeXss = await codeTab.evaluate(() => (window as unknown as Record<string, unknown>).__codeXss);
    assert.equal(codeXss, undefined);
  } finally {
    await codeTab.close();
  }

  // 4. Image viewers (PNG and SVG): inline preview + ?raw=1 headers
  for (const imgPath of ["pixel.png", "diagram.svg"]) {
    const imgTab = await openArtifactTab(imgPath);
    try {
      await imgTab.waitForFunction(() => {
        const img = document.querySelector("[data-image-preview]") as HTMLImageElement | null;
        return img !== null && img.complete && img.naturalWidth > 0;
      });
      const rawHeaders = await imgTab.evaluate(async (p) => {
        const res = await fetch(`${p}?raw=1`);
        return {
          status: res.status,
          csp: res.headers.get("content-security-policy"),
          nosniff: res.headers.get("x-content-type-options"),
        };
      }, `/sessions/${sessionId}/files/${imgPath}`);
      assert.equal(rawHeaders.status, 200);
      assert.equal(rawHeaders.csp, "default-src 'none'; sandbox");
      assert.equal(rawHeaders.nosniff, "nosniff");
    } finally {
      await imgTab.close();
    }
  }

  // 5. Direct navigation/fetch for .bin and traversal returns 404
  const badStatuses = await bobPage.evaluate(async (sid) => {
    const paths = [
      `/sessions/${sid}/files/archive.bin`,
      `/sessions/${sid}/files/%2e%2e/secrets`,
      `/sessions/${sid}/files/.git/HEAD`,
      `/sessions/${sid}/files/report.md?raw=1`,
    ];
    const results: Record<string, number> = {};
    for (const p of paths) {
      const res = await fetch(p);
      results[p] = res.status;
    }
    return results;
  }, sessionId);
  for (const [p, status] of Object.entries(badStatuses)) {
    assert.equal(status, 404, `Expected 404 for ${p}`);
  }

  return { sessionId, sessionUrl };
}
