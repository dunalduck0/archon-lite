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
  await page.selectOption("[data-standin-account]", account);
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
  await page.selectOption("[data-standin-account]", "9001");
  await page.click("[data-github-signin]");
  await page.locator("[data-not-admitted-message]").waitFor({ state: "visible" });
  const deniedText = (await page.locator("[data-not-admitted-message]").textContent())?.trim();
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
    await page.click('[data-theme-option="dark"]');
    await tab2.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  } finally {
    await tab2.close();
  }

  // CSRF-protected Sign out ends this browser session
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

  // 5. Alice (even while Bob holds the turn!) can still answer her own waiting run
  assert.equal(await alicePage.locator('[data-run-action="answer"]').count(), 1);
  await alicePage.fill("[data-answer-input]", "staging");
  await alicePage.click('[data-run-action="answer"] button[type="submit"]');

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
