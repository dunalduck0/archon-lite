import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";
import { chromium } from "playwright-core";
import {
  createVerifiedDisposableProfileDir,
  removeDirWithRetries,
} from "./harness.ts";
import {
  runAdmissionAndLoginJourney,
  runAliceDecisionAndRedactionJourney,
  runDisconnectDurabilityJourney,
  runStopFifoAndResumeJourney,
  runWaitingAnswerAndConflictJourney,
  signInAsStandin,
} from "./journeys.ts";
import {
  UBUNTU_PG_CONTAINER,
  UBUNTU_PG_USER,
  isUbuntuPortListening,
  runDatabaseExists,
  runSsh,
  runUbuntuPostgresIntegrationCheck,
  runWithUbuntuHarness,
  stopUbuntuPostgres,
} from "./ubuntu-harness.ts";

after(async () => {
  await stopUbuntuPostgres();
});

test("Ubuntu PostgreSQL integration: identity + C-02 sessions persistence, rollback, recovery, author grants, and unready DB rejection", async () => {
  await runUbuntuPostgresIntegrationCheck();
});

test("Ubuntu LAN E2E: Flow 1 admission/login/logout + Flow 3 disconnect, Waiting/Answer + conflict, and Stop/FIFO/Resume over 192.168.1.55:4302", async () => {
  await runWithUbuntuHarness(async ({ url, context, page }) => {
    await runAdmissionAndLoginJourney({ url, context, page });
    await runDisconnectDurabilityJourney({ url, context, page });
    await runWaitingAnswerAndConflictJourney({ url, context, page });
    await runStopFifoAndResumeJourney({ url, context, page });
  });
});

test("Ubuntu LAN E2E: real server restart preserves PostgreSQL sessions/turns/runs, multi-user Alice & Bob ownership, waiting questions, FIFO recovery, and stopped runs", async () => {
  await runWithUbuntuHarness(
    async ({ url, context, page, dbName, restartServer }) => {
      const bobProfileDir = createVerifiedDisposableProfileDir();
      let bobContext: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;

      try {
        // Alice signs in and creates a shared session
        await signInAsStandin(page, url, "1001");
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.fill("#session-title", "Ubuntu PG Multi-User Recovery");
        await Promise.all([
          page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
          page.click('[data-new-session-form] button[type="submit"]'),
        ]);

        const sessionUrl = page.url();
        const match = /\/sessions\/([0-9a-f-]+)$/i.exec(sessionUrl);
        assert.ok(match && match[1]);
        const sessionId = match[1];

        // Run 1 (Alice): Waiting run (must stay waiting & answerable ONLY by Alice across restart)
        await page.fill("#prompt-input", "[fixture:waiting] survive restart");
        await page.click(".composer-submit");
        await page.waitForFunction(() => {
          const badges = [...document.querySelectorAll("[data-run-badge]")];
          return badges.length === 1 && badges[0]?.textContent?.trim() === "waiting";
        });

        // Run 2 (Alice): Waiting run that Alice Stops (must stay stopped across restart)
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

        // Run 3 (Alice): Slow-stream running run (interrupted by server restart)
        await page.fill("#prompt-input", "[fixture:slow-stream] interrupted by restart");
        await page.click(".composer-submit");
        await page.waitForFunction(() => {
          const badges = [...document.querySelectorAll("[data-run-badge]")];
          return badges.length === 3 && badges[2]?.textContent?.trim() === "running";
        });

        // Bob signs in in a separate Edge context, claims the turn, and queues Run 4!
        bobContext = await chromium.launchPersistentContext(bobProfileDir, {
          channel: "msedge",
          headless: true,
          viewport: { width: 1280, height: 800 },
        });
        const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());
        await signInAsStandin(bobPage, url, "1002");
        await bobPage.goto(sessionUrl, { waitUntil: "domcontentloaded" });
        await bobPage.click("[data-claim-turn-button]");
        await bobPage.waitForSelector("#prompt-input");
        await bobPage.fill("#prompt-input", "Bob queued task recovered after restart");
        await bobPage.click(".composer-submit");
        await bobPage.waitForFunction(() => {
          const badges = [...document.querySelectorAll("[data-run-badge]")];
          return badges.length === 4;
        });

        // Close both pages before restarting Ubuntu server
        await page.close();
        await bobPage.close();

        // Perform real Ubuntu server restart over the same PostgreSQL DATABASE_URL
        await restartServer();

        // Independently correlate session ID, turn holder, participants, and runs directly in PostgreSQL
        const pgVerify = await runSsh(
          `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT s.turn_holder_id || '|' || (SELECT COUNT(*) FROM sessions_runs r WHERE r.session_id = s.id) || '|' || (SELECT COUNT(*) FROM sessions_participants p WHERE p.session_id = s.id) FROM sessions_sessions s WHERE s.id = '${sessionId}';"`,
        );
        assert.equal(pgVerify.trim(), "1002|4|2", "PostgreSQL must hold session, Bob as turn holder, 4 runs, and 2 participants");

        // Reopen session as Alice & Bob against restarted Ubuntu server
        const aliceRecovered = await context.newPage();
        const bobRecovered = await bobContext.newPage();
        try {
          await aliceRecovered.goto(sessionUrl, { waitUntil: "domcontentloaded" });
          await bobRecovered.goto(sessionUrl, { waitUntil: "domcontentloaded" });
          assert.equal(new URL(aliceRecovered.url()).pathname, `/sessions/${sessionId}`);
          assert.equal(new URL(bobRecovered.url()).pathname, `/sessions/${sessionId}`);

          // Wait for recovered Run 3 (Alice) and queued Run 4 (Bob) to finish in order
          await aliceRecovered.waitForFunction(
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

          // Turn holder is still Bob across restart (Alice sees Claim turn, Bob has composer)
          await aliceRecovered.locator("[data-claim-turn-button]").waitFor({ state: "visible" });
          await bobRecovered.locator("#prompt-input").waitFor({ state: "visible" });

          // Stopped Run 2 must still be stopped with Resume visible ONLY to Alice (author), not Bob
          await aliceRecovered.locator("[data-resume-run]").first().waitFor({ state: "visible" });
          assert.equal(await bobRecovered.locator("[data-resume-run]").count(), 0);

          // Bob sees read-only waiting notice for Alice's Run 1 and has zero visible Answer buttons
          assert.equal(await bobRecovered.locator("[data-answer-submit]:visible").count(), 0);
          const bobHtml = await bobRecovered.content();
          assert.match(bobHtml, /Waiting for alice to answer/);

          // Run 3 and Run 4 outputs must be intact
          const run3Text = (await aliceRecovered.locator(".message--assistant .message-body").nth(2).textContent()) ?? "";
          const run4Text = (await aliceRecovered.locator(".message--assistant .message-body").nth(3).textContent()) ?? "";
          assert.match(run3Text, /Chunk 4 complete\./);
          assert.match(run4Text, /Bob queued task recovered after restart/);

          // Alice (even while Bob holds the turn) answers her own waiting Run 1 -> finished!
          await aliceRecovered.locator("[data-run-question]").first().waitFor({ state: "visible" });
          await aliceRecovered.locator("[data-answer-input]").first().fill("ubuntu-pg-recovered");
          await aliceRecovered.locator("[data-answer-submit]").first().click();

          await aliceRecovered.waitForFunction(() => {
            const badges = [...document.querySelectorAll("[data-run-badge]")];
            return badges[0]?.textContent?.trim() === "finished";
          });
          const run1Text = (await aliceRecovered.locator(".message--assistant .message-body").first().textContent()) ?? "";
          assert.match(run1Text, /Using target environment:\s*ubuntu-pg-recovered/);
        } finally {
          await aliceRecovered.close();
          await bobRecovered.close();
        }
      } finally {
        if (bobContext !== undefined) {
          try {
            await bobContext.close();
          } catch {
            // Ensure temporary profile is still removed.
          }
        }
        await removeDirWithRetries(bobProfileDir);
      }
    },
    { admittedGithubIds: "1001,1002" },
  );
});

test("Ubuntu LAN E2E: M-09 Alice v1.0 §6 decision workflow, shared Memory, deduplicated agent note, split-secret redaction, and PostgreSQL persistence across server restart", async () => {
  await runWithUbuntuHarness(
    async ({ url, context, page: alicePage, dbName, restartServer }) => {
      const bobProfileDir = createVerifiedDisposableProfileDir();
      let bobContext: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;

      try {
        bobContext = await chromium.launchPersistentContext(bobProfileDir, {
          channel: "msedge",
          headless: true,
          viewport: { width: 1280, height: 800 },
        });
        const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());

        const { workflowSessionId, workflowSessionUrl } =
          await runAliceDecisionAndRedactionJourney({ url, alicePage, bobPage });

        // Close browser tabs before restarting the actual Ubuntu Node server
        await alicePage.close();
        await bobPage.close();

        await restartServer();

        // Correlate persisted memory_entries, sessions_turns, and sessions_events directly in PostgreSQL
        const pgCounts = await runSsh(
          `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT (SELECT COUNT(*) FROM memory_entries WHERE author_id = '1001' AND source_session_id = '${workflowSessionId}') || '|' || (SELECT COUNT(*) FROM sessions_turns WHERE session_id = '${workflowSessionId}' AND kind = 'agent_note' AND author_id = '1001') || '|' || (SELECT COUNT(*) FROM memory_entries WHERE content LIKE '%ghp_%' OR content LIKE '%supersecretpass%') || '|' || (SELECT COUNT(*) FROM sessions_turns WHERE content LIKE '%ghp_%' OR content LIKE '%supersecretpass%') || '|' || (SELECT COUNT(*) FROM sessions_events WHERE payload_json::text LIKE '%ghp_%' OR payload_json::text LIKE '%supersecretpass%') || '|' || (SELECT COUNT(*) FROM sessions_turns WHERE session_id = '${workflowSessionId}' AND content LIKE '%[REDACTED]%');"`,
        );
        const [
          aliceMemCount,
          aliceNoteCount,
          rawMemSecrets,
          rawTurnSecrets,
          rawEventSecrets,
          redactedTurnCount,
        ] = pgCounts.trim().split("|");
        assert.equal(aliceMemCount, "1", `expected 1 Alice memory_entries row, got ${pgCounts}`);
        assert.equal(aliceNoteCount, "1", `expected 1 deduplicated Alice agent_note row, got ${pgCounts}`);
        assert.equal(rawMemSecrets, "0", `raw secret leaked into memory_entries: ${pgCounts}`);
        assert.equal(rawTurnSecrets, "0", `raw secret leaked into sessions_turns: ${pgCounts}`);
        assert.equal(rawEventSecrets, "0", `raw secret leaked into sessions_events: ${pgCounts}`);
        assert.ok(
          Number(redactedTurnCount) >= 1,
          `expected [REDACTED] persisted in sessions_turns, got ${pgCounts}`,
        );

        // Reopen Alice's session in Edge after restart and verify live UI persistence
        const aliceAfterRestart = await context.newPage();
        try {
          await aliceAfterRestart.goto(workflowSessionUrl, { waitUntil: "domcontentloaded" });
          assert.equal(
            await aliceAfterRestart
              .locator('.message--agent-note[data-turn-kind="agent_note"]')
              .count(),
            1,
          );
          const domText = (await aliceAfterRestart.locator("[data-messages]").textContent()) ?? "";
          assert.match(domText, /Database Pooling Architecture/);
          assert.match(domText, /Agent note/);
          assert.match(domText, /@alice/);
          assert.match(domText, /\[REDACTED\]/);
          assert.equal(domText.includes("ghp_"), false);
          assert.equal(domText.includes("supersecretpass"), false);
        } finally {
          await aliceAfterRestart.close();
        }
      } finally {
        if (bobContext !== undefined) {
          try {
            await bobContext.close();
          } catch {
            // Ensure temporary profile is still removed.
          }
        }
        await removeDirWithRetries(bobProfileDir);
      }
    },
    { admittedGithubIds: "1001,1002" },
  );
});

test("Ubuntu LAN E2E: forced failure cleans up Ubuntu server process, port 4302, run database, and Windows Edge profile, permitting clean rerun", async () => {
  let capturedProfileDir = "";
  let capturedDbName = "";

  await assert.rejects(
    () =>
      runWithUbuntuHarness(
        async ({ page, url }) => {
          await page.goto(`${url}/login`, { waitUntil: "domcontentloaded" });
          throw new Error("FORCED_UBUNTU_E2E_FAILURE");
        },
        {
          onReady: ({ profileDir, dbName }) => {
            capturedProfileDir = profileDir;
            capturedDbName = dbName;
          },
        },
      ),
    /FORCED_UBUNTU_E2E_FAILURE/,
  );

  assert.ok(capturedProfileDir.length > 0);
  assert.ok(capturedDbName.length > 0);
  assert.equal(fs.existsSync(capturedProfileDir), false, "temporary Edge profile must be deleted on failure");
  assert.equal(await isUbuntuPortListening(), false, "Ubuntu port 4302 must be released on failure");
  assert.equal(await runDatabaseExists(capturedDbName), false, "temporary run database must be dropped on failure");

  // Clean rerun must immediately succeed
  await runWithUbuntuHarness(async ({ url, page }) => {
    await signInAsStandin(page, url, "1001");
    assert.equal(await page.locator("#new-session-heading").textContent(), "Sessions");
  });
});
