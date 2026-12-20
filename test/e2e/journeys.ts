import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";

export interface BrowserJourneyTarget {
  readonly url: string;
  readonly context: BrowserContext;
  readonly page: Page;
}

export async function runDisconnectDurabilityJourney(
  target: BrowserJourneyTarget,
): Promise<{ sessionId: string; sessionUrl: string }> {
  const { url, context, page } = target;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.fill("#session-title", "Disconnect Durability");
  await Promise.all([
    page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
    page.click('button[type="submit"]'),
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
      page.click('button[type="submit"]'),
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
      page.click('button[type="submit"]'),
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
