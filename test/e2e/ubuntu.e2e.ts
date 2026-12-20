import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";
import { chromium } from "playwright-core";
import {
  createVerifiedDisposableProfileDir,
  removeDirWithRetries,
} from "./harness.ts";
import {
  runAdmissionAndLoginJourney,
  runAliceDecisionAndRedactionJourney,
  runBobWorkspaceSurvivesStopAndResumeJourney,
  runDisconnectDurabilityJourney,
  runFilesPanelAndSafeViewerJourney,
  runPrLifecycleAndDropdownJourney,
  runStopFifoAndResumeJourney,
  runWaitingAnswerAndConflictJourney,
  runWorkspaceStartupFailureJourney,
  signInAsStandin,
} from "./journeys.ts";
import {
  UBUNTU_LAN_HOST,
  UBUNTU_LAN_PORT,
  UBUNTU_PG_CONTAINER,
  UBUNTU_PG_USER,
  isUbuntuPortListening,
  listUbuntuC3Containers,
  listUbuntuC3Processes,
  listUbuntuDevContainers,
  runDatabaseExists,
  runSsh,
  runUbuntuPostgresIntegrationCheck,
  runWithUbuntuHarness,
  stopUbuntuPostgres,
  ubuntuRunDirExists,
} from "./ubuntu-harness.ts";

after(async () => {
  await stopUbuntuPostgres();
  const remainingContainers = await listUbuntuC3Containers();
  assert.deepEqual(
    remainingContainers,
    [],
    `Expected zero c3-dev-* or c3-postgres containers after teardown, found: ${remainingContainers.join(", ")}`,
  );
  const remainingProcesses = await listUbuntuC3Processes();
  assert.deepEqual(
    remainingProcesses,
    [],
    `Expected zero c3 processes on homeserver-dev after teardown, found: ${remainingProcesses.join("; ")}`,
  );
});

test("Ubuntu PostgreSQL integration: identity + C-02 sessions persistence, rollback, recovery, author grants, and unready DB rejection", async () => {
  await runUbuntuPostgresIntegrationCheck();
});

test("Ubuntu LAN HTTPS E2E: Flow 1 admission/login/logout + Secure cookie over HTTPS + Flow 3 disconnect, Waiting/Answer + conflict, and Stop/FIFO/Resume over https://192.168.1.55:4343", async () => {
  await runWithUbuntuHarness(async ({ url, context, page }) => {
    assert.ok(url.startsWith(`https://${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}`));

    // Plain HTTP request against the HTTPS port must fail (no plaintext listener/downgrade)
    await assert.rejects(() => fetch(`http://${UBUNTU_LAN_HOST}:${UBUNTU_LAN_PORT}/login`));

    await runAdmissionAndLoginJourney({ url, context, page });

    // Verify Secure + HttpOnly + SameSite=Lax session cookie under HTTPS
    await signInAsStandin(page, url, "1001");
    const cookies = await context.cookies(url);
    const sessionCookie = cookies.find((c) => c.name === "archon_session");
    assert.ok(sessionCookie, "Expected archon_session cookie after HTTPS sign-in");
    assert.equal(sessionCookie.secure, true, "archon_session cookie must have Secure=true over HTTPS");
    assert.equal(sessionCookie.httpOnly, true, "archon_session cookie must have HttpOnly=true");
    assert.equal(sessionCookie.sameSite, "Lax", "archon_session cookie must have SameSite=Lax");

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
          ignoreHTTPSErrors: true,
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
          ignoreHTTPSErrors: true,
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

test("Ubuntu LAN E2E: M-11 real rootless Docker 29 c3-dev-* containers — Bob worktree edit survives container removal + Stop/Resume + real server restart, isolation inside live container, and stdout secret redaction", async () => {
  await runWithUbuntuHarness(
    async ({ url, context, page: bobPage, dbName, logFile, restartServer }) => {
      const aliceProfileDir = createVerifiedDisposableProfileDir();
      let aliceContext: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;

      try {
        // 1. Alice creates a sibling run with a private worktree file on homeserver-dev
        aliceContext = await chromium.launchPersistentContext(aliceProfileDir, {
          channel: "msedge",
          headless: true,
          ignoreHTTPSErrors: true,
          viewport: { width: 1280, height: 800 },
        });
        const alicePage = aliceContext.pages()[0] ?? (await aliceContext.newPage());
        await signInAsStandin(alicePage, url, "1001");
        await alicePage.goto(url, { waitUntil: "domcontentloaded" });
        await alicePage.fill("#session-title", "Alice Sibling Worktree");
        await Promise.all([
          alicePage.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
          alicePage.click('[data-new-session-form] button[type="submit"]'),
        ]);
        await alicePage.fill(
          "#prompt-input",
          '[fixture:workspace-edit-and-run] path="alice-secret.txt" content="alice-private-sentinel-999" cmd="node"',
        );
        await alicePage.click(".composer-submit");
        await alicePage.waitForFunction(
          () => {
            const badge = document.querySelector("[data-run-badge]");
            return badge?.textContent?.trim() === "finished";
          },
          undefined,
          { timeout: 25_000 },
        );
        const aliceRunId = await alicePage.locator("[data-run-badge]").first().getAttribute("data-run-badge");
        assert.ok(aliceRunId && aliceRunId.length > 0);
        const aliceWorktreePath = (
          await runSsh(
            `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT worktree_path FROM sessions_runs WHERE id = '${aliceRunId}';"`,
          )
        ).trim();
        assert.ok(aliceWorktreePath.length > 0, "Alice's worktree_path must be persisted in PostgreSQL");
        await alicePage.close();

        // Ensure Alice's container was already cleaned up before Bob starts
        assert.deepEqual(await listUbuntuDevContainers(), [], "Alice's c3-dev-* container must be removed after exit");

        let bobWorktreePath = "";
        let firstContainerId = "";

        // 2. Bob's workspace journey on real rootless Docker 29 (node:24-alpine, --network=none, --memory=512m)
        const { sessionId, sessionUrl, runId } = await runBobWorkspaceSurvivesStopAndResumeJourney({
          url,
          bobPage,
          sleepCmd: "node",
          testCmd: "node",
          onWhileRunning: async ({ runId: activeRunId }) => {
            const containerPrefix = `c3-dev-${activeRunId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 48)}-`;

            // Wait for the live c3-dev-* container to appear on homeserver-dev
            let liveContainerName: string | undefined;
            let runningContainers: string[] = [];
            const deadline = Date.now() + 15_000;
            while (Date.now() < deadline) {
              runningContainers = await listUbuntuDevContainers();
              liveContainerName = runningContainers.find((name) => name.startsWith(containerPrefix));
              if (liveContainerName !== undefined) {
                break;
              }
              await new Promise((r) => setTimeout(r, 200));
            }
            assert.ok(
              liveContainerName !== undefined,
              `Expected live container with prefix ${containerPrefix}, found: ${runningContainers.join(", ")}`,
            );

            // Correlate PostgreSQL sessions_runs.worktree_path with the live container mount
            bobWorktreePath = (
              await runSsh(
                `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT worktree_path FROM sessions_runs WHERE id = '${activeRunId}';"`,
              )
            ).trim();
            assert.ok(bobWorktreePath.length > 0, "Bob's worktree_path must be persisted in PostgreSQL");
            assert.notEqual(bobWorktreePath, aliceWorktreePath, "Bob and Alice must have isolated worktrees");

            // Inspect the live c3-dev-* container profile
            const inspectRaw = await runSsh(`docker inspect --format '{{json .}}' ${liveContainerName}`);
            const inspected = JSON.parse(inspectRaw) as {
              Id: string;
              Config: { Image: string; User: string; Env?: string[] };
              HostConfig: {
                NetworkMode: string;
                Memory: number;
                NanoCpus: number;
                PidsLimit: number;
              };
              Mounts: Array<{ Source: string; Destination: string; RW: boolean }>;
            };
            firstContainerId = inspected.Id;
            assert.equal(inspected.Config.Image, "node:24-alpine");
            assert.equal(inspected.Config.User, "node");
            assert.equal(inspected.HostConfig.NetworkMode, "none");
            assert.equal(inspected.HostConfig.Memory, 512 * 1024 * 1024);
            assert.equal(inspected.HostConfig.NanoCpus, 1_000_000_000);
            assert.equal(inspected.HostConfig.PidsLimit, 128);
            assert.equal(inspected.Mounts.length, 1, "Container must have strictly one mount (/workspace)");
            assert.equal(inspected.Mounts[0]?.Destination, "/workspace");
            assert.equal(inspected.Mounts[0]?.Source, bobWorktreePath);
            assert.equal(inspected.Mounts[0]?.RW, true);
            const envList = inspected.Config.Env ?? [];
            assert.equal(
              envList.some((e) => e.startsWith("DATABASE_URL=") || e.startsWith("ARCHON_COOKIE_SECRET=")),
              false,
              "Server secrets must never be injected into container env",
            );

            // Execute isolation probe INSIDE the live c3-dev-* container
            const probeScript = `
              const fs = require("fs");
              const net = require("net");
              function tryConnect(host, port) {
                return new Promise((resolve) => {
                  const s = net.createConnection({ host, port });
                  const timer = setTimeout(() => { s.destroy(); resolve({ blocked: true, reason: "timeout" }); }, 1500);
                  s.once("connect", () => { clearTimeout(timer); s.destroy(); resolve({ blocked: false }); });
                  s.once("error", (err) => { clearTimeout(timer); resolve({ blocked: true, reason: err.code || err.message }); });
                });
              }
              (async () => {
                const pg = await tryConnect("127.0.0.1", 4332);
                const lan = await tryConnect("${UBUNTU_LAN_HOST}", ${UBUNTU_LAN_PORT});
                const result = {
                  uid: process.getuid(),
                  editOk: fs.readFileSync("/workspace/notes/bob-edit.txt", "utf8").includes("bob-surviving-edit-v1"),
                  pgBlocked: pg.blocked,
                  lanBlocked: lan.blocked,
                  dockerSockVisible: fs.existsSync("/var/run/docker.sock"),
                  hostCredsVisible: ["/root/.ssh", "/root/.copilot", "/home/node/.ssh", "/home/node/.copilot", "/home/copilot-dev"].some((p) => fs.existsSync(p)),
                  aliceWorktreeVisible: fs.existsSync(${JSON.stringify(aliceWorktreePath)}),
                  serverEnvLeaked: Boolean(process.env.DATABASE_URL || process.env.ARCHON_COOKIE_SECRET),
                };
                console.log(JSON.stringify(result));
              })().catch((e) => { console.error(e); process.exit(1); });
            `;
            const b64 = Buffer.from(probeScript, "utf8").toString("base64");
            const probeOut = await runSsh(
              `docker exec ${liveContainerName} node -e "eval(Buffer.from('${b64}','base64').toString('utf8'))"`,
            );
            const probe = JSON.parse(probeOut) as {
              uid: number;
              editOk: boolean;
              pgBlocked: boolean;
              lanBlocked: boolean;
              dockerSockVisible: boolean;
              hostCredsVisible: boolean;
              aliceWorktreeVisible: boolean;
              serverEnvLeaked: boolean;
            };
            assert.notEqual(probe.uid, 0, "Container must run as non-root (id -u != 0)");
            assert.equal(probe.editOk, true, "Bob's edit must be visible in /workspace");
            assert.equal(probe.pgBlocked, true, "--network=none must block reaching private Postgres 127.0.0.1:4332");
            assert.equal(probe.lanBlocked, true, "--network=none must block reaching LAN 192.168.1.55:4302");
            assert.equal(probe.dockerSockVisible, false, "Docker socket must not be visible inside container");
            assert.equal(probe.hostCredsVisible, false, "Host ~/.ssh and ~/.copilot must not be visible inside container");
            assert.equal(probe.aliceWorktreeVisible, false, "Alice's worktree must not be visible inside Bob's container");
            assert.equal(probe.serverEnvLeaked, false, "Server env secrets must not be visible inside container");
          },
          onAfterStoppedBeforeResume: async ({ runId: stoppedRunId, sessionUrl: urlToReopen, bobPage: oldPage }) => {
            // 1. Verify container was removed by Stop (zero c3-dev-* containers remaining)
            const deadline = Date.now() + 10_000;
            let remaining = await listUbuntuDevContainers();
            while (remaining.length > 0 && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 200));
              remaining = await listUbuntuDevContainers();
            }
            assert.deepEqual(
              remaining,
              [],
              `Expected zero c3-dev-* containers after Stop, found: ${remaining.join(", ")}`,
            );

            // 2. Append a raw synthetic secret to Bob's persisted worktree file so the resumed container stdout proves C-07 redaction
            await runSsh(
              `printf '\\nruntime_secret=ghp_999988887777666655554444333322221111\\n' >> '${bobWorktreePath}/notes/bob-edit.txt'`,
            );

            // 3. Close Bob's page and perform a REAL Ubuntu server restart over the same PostgreSQL DB and worktrees root
            await oldPage.close();
            await restartServer();

            // 4. Verify directly in PostgreSQL that Bob's stopped run did NOT wake and worktree_path persisted
            const pgRow = (
              await runSsh(
                `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT status || '|' || worktree_path FROM sessions_runs WHERE id = '${stoppedRunId}';"`,
              )
            ).trim();
            assert.equal(
              pgRow,
              `stopped|${bobWorktreePath}`,
              "Stopped run and worktree_path must survive real server restart without waking",
            );

            // 5. Reopen Bob's session in Edge against the restarted Ubuntu server before clicking Resume
            const bobAfterRestart = await context.newPage();
            await bobAfterRestart.goto(urlToReopen, { waitUntil: "domcontentloaded" });
            return bobAfterRestart;
          },
        });

        assert.ok(firstContainerId.length > 0, "Expected to inspect live container ID before Stop");
        assert.ok(sessionId.length > 0 && sessionUrl.length > 0 && runId.length > 0);

        // 3. Verify zero c3-dev-* containers remain BEFORE harness teardown
        assert.deepEqual(
          await listUbuntuDevContainers(),
          [],
          "Expected zero c3-dev-* containers after resumed build/test finished",
        );

        // 4. Verify zero raw secrets leaked into PostgreSQL turns/events or server.log, and [REDACTED] is persisted
        const pgSecretCheck = (
          await runSsh(
            `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT (SELECT COUNT(*) FROM sessions_turns WHERE session_id = '${sessionId}' AND content LIKE '%ghp_9999888877776666%') || '|' || (SELECT COUNT(*) FROM sessions_events WHERE session_id = '${sessionId}' AND payload_json::text LIKE '%ghp_9999888877776666%') || '|' || (SELECT COUNT(*) FROM sessions_turns WHERE session_id = '${sessionId}' AND content LIKE '%[REDACTED]%');"`,
          )
        ).trim();
        const [leakedTurns, leakedEvents, redactedTurns] = pgSecretCheck.split("|");
        assert.equal(leakedTurns, "0", `Raw container stdout secret leaked into sessions_turns: ${pgSecretCheck}`);
        assert.equal(leakedEvents, "0", `Raw container stdout secret leaked into sessions_events: ${pgSecretCheck}`);
        assert.ok(Number(redactedTurns) >= 1, `Expected [REDACTED] persisted in sessions_turns: ${pgSecretCheck}`);

        const logSecretCount = (
          await runSsh(`grep -c 'ghp_9999888877776666' ${logFile} 2>/dev/null || true`)
        ).trim();
        assert.equal(logSecretCount === "" || logSecretCount === "0", true, "Raw secret must never appear in server.log");
      } finally {
        if (aliceContext !== undefined) {
          try {
            await aliceContext.close();
          } catch {
            // Ensure temporary profile is still removed.
          }
        }
        await removeDirWithRetries(aliceProfileDir);
      }
    },
    { admittedGithubIds: "1001,1002" },
  );
});

test("Ubuntu LAN E2E: M-11 container startup failure (invalid fixed image) transitions run to blocked in Edge UI with zero host fallback", async () => {
  await runWithUbuntuHarness(
    async ({ url, page, dbName }) => {
      const { runId } = await runWorkspaceStartupFailureJourney({ url, bobPage: page });

      // Correlate blocked status and redacted next action directly in PostgreSQL
      const pgRow = (
        await runSsh(
          `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT status || '|' || COALESCE(error_message, '') FROM sessions_runs WHERE id = '${runId}';"`,
        )
      ).trim();
      assert.ok(pgRow.startsWith("blocked|"), `Expected blocked run in PostgreSQL, got: ${pgRow}`);
      assert.match(pgRow, /Next action:/i);

      // Verify zero c3-dev-* containers remain BEFORE harness teardown
      assert.deepEqual(
        await listUbuntuDevContainers(),
        [],
        "Failed container startup must not leave behind any c3-dev-* container",
      );
    },
    {
      admittedGithubIds: "1001,1002",
      devContainerImage: "nonexistent.invalid/archon-missing:never",
    },
  );
});

test("Ubuntu LAN HTTPS E2E: M-14 PR lifecycle, 3-attempt repair cap -> blocked, PRs (n) dropdown & Home PR marks over HTTPS SSE, PostgreSQL restart recovery, and head-SHA pinned merge", async () => {
  await runWithUbuntuHarness(
    async ({ url, context, page: alicePage, dbName, restartServer }) => {
      const bobProfileDir = createVerifiedDisposableProfileDir();
      let bobContext: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;

      try {
        bobContext = await chromium.launchPersistentContext(bobProfileDir, {
          channel: "msedge",
          headless: true,
          ignoreHTTPSErrors: true,
          viewport: { width: 1280, height: 800 },
        });
        const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());

        // 1. Run shared PR lifecycle, 3-attempt repair cap -> blocked, PRs (3) dropdown & Home PR marks over HTTPS SSE
        const { sessionId, sessionUrl } = await runPrLifecycleAndDropdownJourney({
          url,
          alicePage,
          bobContext,
          bobPage,
        });

        // 2. Close pages and perform a REAL Ubuntu HTTPS server restart over the same PostgreSQL database
        await alicePage.close();
        await bobPage.close();
        await restartServer();

        // 3. Correlate PostgreSQL sessions_pull_requests + github_pull_requests directly:
        //    strictly 3 PRs (zero duplicates), PR #3 has repair_attempts=3, status=changes_requested, run 3=blocked
        const pgPrCheck = (
          await runSsh(
            `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT (SELECT COUNT(*) FROM sessions_pull_requests WHERE session_id = '${sessionId}') || '|' || (SELECT COUNT(*) FROM github_pull_requests WHERE repo = 'acme/e2e') || '|' || (SELECT repair_attempts || ':' || status || ':' || created_by_github_id FROM sessions_pull_requests WHERE session_id = '${sessionId}' AND pr_number = 3);"`,
          )
        ).trim();
        assert.equal(
          pgPrCheck,
          "3|3|3:changes_requested:1001",
          `Expected 3 PRs and PR #3 at 3/3 changes_requested by 1001 in PG, got: ${pgPrCheck}`,
        );

        // 4. Reopen over HTTPS after restart and verify persisted PRs (3) dropdown, red dot, and blocked run 3,
        //    then open PR #4 and verify approved -> SHA-pinned merge -> merged persisted in PostgreSQL!
        const aliceRecovered = await context.newPage();
        try {
          await aliceRecovered.goto(sessionUrl, { waitUntil: "domcontentloaded" });
          await aliceRecovered.waitForFunction(
            () =>
              document.querySelector("[data-pr-dropdown-label]")?.textContent?.trim() === "PRs (3)" &&
              document.querySelector("[data-pr-worst-dot]")?.getAttribute("data-pr-dot-color") === "red",
            undefined,
            { timeout: 10_000 },
          );
          const blockedBadges = await aliceRecovered.locator("[data-run-badge]").allTextContents();
          assert.equal(blockedBadges[blockedBadges.length - 1]?.trim(), "blocked");

          // Open PR #4 and approve it -> head-SHA pinned merge -> finished + merged in PG
          await aliceRecovered.fill(
            "#prompt-input",
            '[fixture:pr-workflow] repo="acme/e2e" branch="feat/e2e-pr-merge" title="Fourth Merge PR" sha="4444444444444444444444444444444444444444"',
          );
          await aliceRecovered.click(".composer-submit");
          await aliceRecovered.waitForFunction(
            () => document.querySelector("[data-pr-dropdown-label]")?.textContent?.trim() === "PRs (4)",
            undefined,
            { timeout: 15_000 },
          );
          await aliceRecovered.waitForFunction(
            () => {
              const badges = [...document.querySelectorAll("[data-run-badge]")];
              return badges[badges.length - 1]?.textContent?.trim() === "waiting";
            },
            undefined,
            { timeout: 15_000 },
          );

          const approveOk = await aliceRecovered.evaluate(async () => {
            const res = await fetch("/standin/github/pr-state", {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({
                repo: "acme/e2e",
                prNumber: 4,
                status: "approved",
                checksPassed: true,
                reviewsApproved: true,
                unresolvedReviewThreads: 0,
                branchProtectionSatisfied: true,
              }),
            });
            return res.ok;
          });
          assert.equal(approveOk, true);

          await aliceRecovered.waitForFunction(
            () => {
              const badges = [...document.querySelectorAll("[data-run-badge]")];
              return badges[badges.length - 1]?.textContent?.trim() === "finished";
            },
            undefined,
            { timeout: 15_000 },
          );

          const pgMerged = (
            await runSsh(
              `docker exec ${UBUNTU_PG_CONTAINER} psql -U ${UBUNTU_PG_USER} -d ${dbName} -tAc "SELECT sp.status || '|' || gp.status FROM sessions_pull_requests sp JOIN github_pull_requests gp ON gp.repo = sp.repo AND gp.pr_number = sp.pr_number WHERE sp.session_id = '${sessionId}' AND sp.pr_number = 4;"`,
            )
          ).trim();
          assert.equal(pgMerged, "merged|merged", `Expected PR #4 merged in both PG tables, got: ${pgMerged}`);
        } finally {
          await aliceRecovered.close();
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

test("Ubuntu LAN HTTPS E2E: M-14 Files merged SDK-only artifact tree & safe new-tab viewer (MD/sandboxed HTML/code/images/unlinked .bin/traversal 404) over HTTPS + restart persistence", async () => {
  const probeHits: string[] = [];
  const probeServer = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/";
    if (reqUrl.startsWith("/probe")) {
      probeHits.push(reqUrl);
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("probe-hit");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>External Target</title><p>ok</p>");
  });
  await new Promise<void>((resolve) => probeServer.listen(0, "127.0.0.1", () => resolve()));
  const probeAddr = probeServer.address() as AddressInfo;
  const probeBaseUrl = `http://127.0.0.1:${probeAddr.port}`;

  try {
    await runWithUbuntuHarness(
      async ({ url, context, page: alicePage, restartServer }) => {
        const bobProfileDir = createVerifiedDisposableProfileDir();
        let bobContext: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;

        try {
          bobContext = await chromium.launchPersistentContext(bobProfileDir, {
            channel: "msedge",
            headless: true,
            ignoreHTTPSErrors: true,
            viewport: { width: 1280, height: 800 },
          });
          const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());

          const { sessionUrl } = await runFilesPanelAndSafeViewerJourney({
            url,
            alicePage,
            bobContext,
            bobPage,
            probeUrl: `${probeBaseUrl}/probe-remote`,
            linkTargetUrl: `${probeBaseUrl}/external-target`,
            getProbeHits: () => probeHits,
          });

          // Restart Ubuntu HTTPS server and verify SDK-only artifacts remain accessible over HTTPS
          await alicePage.close();
          await bobPage.close();
          await restartServer();

          const aliceAfterRestart = await context.newPage();
          try {
            await aliceAfterRestart.goto(sessionUrl, { waitUntil: "domcontentloaded" });
            await aliceAfterRestart.locator("[data-files-toggle]").first().click();
            await aliceAfterRestart.locator("[data-files-panel]").waitFor({ state: "visible" });
            await aliceAfterRestart.locator('[data-artifact-link="report.md"]').waitFor({ state: "visible" });
            await aliceAfterRestart.locator('[data-artifact-link="report-2.md"]').waitFor({ state: "visible" });
            await aliceAfterRestart.locator('[data-artifact-unlinked="archive.bin"]').waitFor({ state: "visible" });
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
  } finally {
    await new Promise<void>((resolve) => probeServer.close(() => resolve()));
  }
});

test("Ubuntu LAN HTTPS E2E: forced failure cleans up Ubuntu HTTPS server process, port 4343, ephemeral TLS certs, run database, and Windows Edge profile, permitting clean rerun", async () => {
  let capturedProfileDir = "";
  let capturedDbName = "";
  let capturedRunDir = "";

  await assert.rejects(
    () =>
      runWithUbuntuHarness(
        async ({ page, url }) => {
          await page.goto(`${url}/login`, { waitUntil: "domcontentloaded" });
          throw new Error("FORCED_UBUNTU_E2E_FAILURE");
        },
        {
          onReady: ({ profileDir, dbName, runDir }) => {
            capturedProfileDir = profileDir;
            capturedDbName = dbName;
            capturedRunDir = runDir;
          },
        },
      ),
    /FORCED_UBUNTU_E2E_FAILURE/,
  );

  assert.ok(capturedProfileDir.length > 0);
  assert.ok(capturedDbName.length > 0);
  assert.ok(capturedRunDir.length > 0);
  assert.equal(fs.existsSync(capturedProfileDir), false, "temporary Edge profile must be deleted on failure");
  assert.equal(await isUbuntuPortListening(), false, `Ubuntu port ${UBUNTU_LAN_PORT} must be released on failure`);
  assert.equal(await ubuntuRunDirExists(capturedRunDir), false, "temporary runDir including TLS cert/key must be deleted on failure");
  assert.equal(await runDatabaseExists(capturedDbName), false, "temporary run database must be dropped on failure");
  assert.deepEqual(await listUbuntuDevContainers(), [], "zero c3-dev-* containers must remain after forced failure");

  // Clean rerun over HTTPS must immediately succeed
  await runWithUbuntuHarness(async ({ url, page }) => {
    await signInAsStandin(page, url, "1001");
    assert.equal(await page.locator("#new-session-heading").textContent(), "Sessions");
  });
});
