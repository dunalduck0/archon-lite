import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  runDisconnectDurabilityJourney,
  runStopFifoAndResumeJourney,
  runWaitingAnswerAndConflictJourney,
} from "./journeys.ts";
import {
  UBUNTU_DATA_DIR,
  isUbuntuPortListening,
  runSsh,
  runWithUbuntuHarness,
} from "./ubuntu-harness.ts";

test("Ubuntu LAN E2E: disconnect durability, Waiting/Answer + stale conflict, and Stop/FIFO/Resume over 192.168.1.55:4302", async () => {
  await runWithUbuntuHarness(async ({ url, context, page }) => {
    await runDisconnectDurabilityJourney({ url, context, page });
    await runWaitingAnswerAndConflictJourney({ url, context, page });
    await runStopFifoAndResumeJourney({ url, context, page });
  });
});

test("Ubuntu LAN E2E: real server restart preserves committed history, waiting questions, FIFO recovery, and stopped runs", async () => {
  await runWithUbuntuHarness(async ({ url, context, page, restartServer }) => {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.fill("#session-title", "Ubuntu Restart Recovery");
    await Promise.all([
      page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
      page.click('button[type="submit"]'),
    ]);

    const sessionUrl = page.url();
    const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
    assert.ok(match && match[1]);
    const sessionId = match[1];

    // Run 1: Waiting run (must stay waiting & answerable across restart)
    await page.fill("#prompt-input", "[fixture:waiting] survive restart");
    await page.click(".composer-submit");
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 1 && badges[0]?.textContent?.trim() === "waiting";
    });

    // Run 2: Waiting run that we Stop (must stay stopped across restart)
    await page.fill("#prompt-input", "[fixture:waiting] stay stopped");
    await page.click(".composer-submit");
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 2 && badges[1]?.textContent?.trim() === "waiting";
    });
    await page.locator("[data-stop-run]").nth(1).click();
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges[1]?.textContent?.trim() === "stopped";
    });

    // Run 3 (running) + Run 4 (queued): both must recover and finish once in FIFO order
    await page.fill("#prompt-input", "[fixture:slow-stream] interrupted by restart");
    await page.click(".composer-submit");
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 3 && badges[2]?.textContent?.trim() === "running";
    });
    await page.fill("#prompt-input", "Queued task recovered after restart");
    await page.click(".composer-submit");
    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 4;
    });

    // Close the browser page before restarting Ubuntu server
    await page.close();

    // Perform real Ubuntu server restart over the same ARCHON_DATA_DIR
    await restartServer();

    // Independently correlate session ID with persisted file on Ubuntu disk
    const persistedCheck = await runSsh(
      `test -f ${UBUNTU_DATA_DIR}/sessions/${sessionId}.json && echo PERSISTED_OK`,
    );
    assert.equal(persistedCheck, "PERSISTED_OK");

    // Reopen session in Edge against restarted Ubuntu server
    const recoveredPage = await context.newPage();
    try {
      await recoveredPage.goto(sessionUrl, { waitUntil: "domcontentloaded" });

      // Wait for recovered Run 3 and queued Run 4 to finish in order
      await recoveredPage.waitForFunction(
        () => {
          const badges = [...document.querySelectorAll("[data-run-badge]")];
          return (
            badges.length === 4 &&
            badges[0]?.textContent?.trim() === "waiting" &&
            badges[1]?.textContent?.trim() === "stopped" &&
            badges[2]?.textContent?.trim() === "finished" &&
            badges[3]?.textContent?.trim() === "finished"
          );
        },
        undefined,
        { timeout: 10_000 },
      );

      // Stopped Run 2 must still be stopped with Resume visible
      await recoveredPage.locator("[data-resume-run]").first().waitFor({ state: "visible" });

      // Run 3 and Run 4 outputs must be intact
      const run3Text = (await recoveredPage.locator(".message--assistant .message-body").nth(2).textContent()) ?? "";
      const run4Text = (await recoveredPage.locator(".message--assistant .message-body").nth(3).textContent()) ?? "";
      assert.match(run3Text, /Chunk 4 complete\./);
      assert.match(run4Text, /Queued task recovered after restart/);

      // Waiting Run 1 must still have its pending question and be answerable!
      await recoveredPage.locator("[data-run-question]").first().waitFor({ state: "visible" });
      await recoveredPage.locator("[data-answer-input]").first().fill("ubuntu-recovered");
      await recoveredPage.locator("[data-answer-submit]").first().click();

      await recoveredPage.waitForFunction(() => {
        const badges = [...document.querySelectorAll("[data-run-badge]")];
        return badges[0]?.textContent?.trim() === "finished";
      });
      const run1Text = (await recoveredPage.locator(".message--assistant .message-body").first().textContent()) ?? "";
      assert.match(run1Text, /Using target environment:\s*ubuntu-recovered/);
    } finally {
      await recoveredPage.close();
    }
  });
});

test("Ubuntu LAN E2E: forced failure cleans up Ubuntu server process, port 4302, and Windows Edge profile, permitting clean rerun", async () => {
  let capturedProfileDir = "";

  await assert.rejects(
    () =>
      runWithUbuntuHarness(
        async ({ page, url }) => {
          await page.goto(url, { waitUntil: "domcontentloaded" });
          throw new Error("FORCED_UBUNTU_E2E_FAILURE");
        },
        {
          onReady: ({ profileDir }) => {
            capturedProfileDir = profileDir;
          },
        },
      ),
    /FORCED_UBUNTU_E2E_FAILURE/,
  );

  assert.ok(capturedProfileDir.length > 0);
  assert.equal(fs.existsSync(capturedProfileDir), false, "temporary Edge profile must be deleted on failure");
  assert.equal(await isUbuntuPortListening(), false, "Ubuntu port 4302 must be released on failure");

  // Clean rerun must immediately succeed
  await runWithUbuntuHarness(async ({ url, page }) => {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("#new-session-heading").textContent(), "Sessions");
  });
});
