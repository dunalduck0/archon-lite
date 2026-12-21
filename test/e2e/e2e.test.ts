import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  E2E_DEFAULT_PORT,
  E2E_HOST,
  createVerifiedDisposableProfileDir,
  findAvailableE2ePort,
  isPortFree,
  removeDirWithRetries,
  runWithE2eHarness,
} from "./harness.ts";
import {
  runAdmissionAndLoginJourney,
  runAliceDecisionAndRedactionJourney,
  runAuthoredMultiUserJourney,
  runBobWorkspaceSurvivesStopAndResumeJourney,
  runDisconnectDurabilityJourney,
  runFilesPanelAndSafeViewerJourney,
  runPrLifecycleAndDropdownJourney,
  runStopFifoAndResumeJourney,
  runWaitingAnswerAndConflictJourney,
  runWorkspaceStartupFailureJourney,
  signInAsStandin,
} from "./journeys.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FORCED_FAILURE_PROBE = path.join(__dirname, "forced-failure-probe.ts");

test("Edge E2E: Flow 1 admission, /login pre-paint theme, outsider 'not admitted', avatar menu, and CSRF logout", async () => {
  await runWithE2eHarness(async ({ url, page, context }) => {
    await runAdmissionAndLoginJourney({ url, page, context });
  });
});

test("Edge E2E: Home smoke, sidebar collapse, session creation, and same-tab + new-tab links", async () => {
  await runWithE2eHarness(async ({ url, page, context }) => {
    await signInAsStandin(page, url, "1001");
    await page.goto(url, { waitUntil: "domcontentloaded" });

    // Pre-stylesheet inline theme bootstrap check
    const headOrder = await page.evaluate(() => {
      const headChildren = [...document.head.children];
      const scriptIdx = headChildren.findIndex(
        (el) => el.tagName === "SCRIPT" && (el.textContent ?? "").includes("archon-lite-theme"),
      );
      const cssIdx = headChildren.findIndex(
        (el) => el.tagName === "LINK" && el.getAttribute("href") === "/assets/styles.css",
      );
      return {
        scriptIdx,
        cssIdx,
        theme: document.documentElement.dataset.theme,
        themePref: document.documentElement.dataset.themePref,
      };
    });
    assert.ok(headOrder.scriptIdx >= 0, "inline theme script must exist in <head>");
    assert.ok(headOrder.cssIdx > headOrder.scriptIdx, "inline theme script must precede stylesheet");
    assert.ok(headOrder.theme === "light" || headOrder.theme === "dark");
    assert.equal(headOrder.themePref, "system");

    // Collapsible sidebar toggles cleanly
    await page.locator('[data-sidebar] [data-sidebar-toggle]').click();
    assert.equal(await page.evaluate(() => document.body.classList.contains("sidebar-collapsed")), true);
    assert.equal(await page.locator(".topbar [data-sidebar-toggle]").getAttribute("aria-expanded"), "false");

    await page.locator(".topbar [data-sidebar-toggle]").click();
    assert.equal(await page.evaluate(() => document.body.classList.contains("sidebar-collapsed")), false);
    assert.equal(await page.locator(".topbar [data-sidebar-toggle]").getAttribute("aria-expanded"), "true");

    // Avatar menu at sidebar bottom shows login, theme selector, and Sign out
    const avatarMenu = page.locator("[data-avatar-menu]");
    assert.equal(await avatarMenu.isVisible(), true);
    assert.match((await avatarMenu.textContent()) ?? "", /alice|1001/i);
    await avatarMenu.locator("summary").click();
    assert.equal(await avatarMenu.locator("[data-theme-switcher]").isVisible(), true);
    assert.equal(await avatarMenu.locator('form[action="/logout"] button[type="submit"]').isVisible(), true);

    // Create named session with target repository via form
    await page.fill("#session-title", "Alpha Session");
    await page.fill("#session-repository", "dunalduck0/archon-lite-arena");
    await Promise.all([
      page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
      page.click('[data-new-session-form] button[type="submit"]'),
    ]);
    const alphaUrl = page.url();
    assert.equal(await page.locator(".session-title").textContent(), "Alpha Session");
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.locator(".session-title").textContent(), "Alpha Session");
    assert.match((await page.locator("body").textContent()) ?? "", /dunalduck0\/archon-lite-arena/);

    // Return home and create blank-title session -> default title
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await Promise.all([
      page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
      page.click('[data-new-session-form] button[type="submit"]'),
    ]);
    const untitledUrl = page.url();
    assert.equal(await page.locator(".session-title").textContent(), "Untitled session");

    // Real <a href="/sessions/:id"> links work in same tab and new tab
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const alphaHref = await page.locator('a.session-link', { hasText: "Alpha Session" }).getAttribute("href");
    assert.ok(alphaHref && alphaUrl.endsWith(alphaHref));

    // Same-tab navigation
    await Promise.all([
      page.waitForURL(alphaUrl),
      page.locator('a.session-link', { hasText: "Alpha Session" }).click(),
    ]);
    assert.equal(await page.locator(".session-title").textContent(), "Alpha Session");

    // New-tab navigation via real link href
    const untitledHref = await page.locator('a.sidebar-link', { hasText: "Untitled session" }).getAttribute("href");
    assert.ok(untitledHref && untitledUrl.endsWith(untitledHref));
    const tab2 = await context.newPage();
    await tab2.goto(`${url}${untitledHref}`, { waitUntil: "domcontentloaded" });
    assert.equal(await tab2.locator(".session-title").textContent(), "Untitled session");
    await tab2.close();
  });
});

test("Edge E2E: live SSE partial-to-complete streaming, A-03 safe Markdown on stream + reload, and failure + FIFO recovery", async () => {
  await runWithE2eHarness(async ({ url, page }) => {
    await signInAsStandin(page, url, "1001");
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.fill("#session-title", "Streaming & Safety");
    await Promise.all([
      page.waitForURL(/\/sessions\/[0-9a-f-]+$/i),
      page.click('[data-new-session-form] button[type="submit"]'),
    ]);

    // Install a MutationObserver to record intermediate partial streamed states before terminal completion
    await page.evaluate(() => {
      const observations: Array<{ text: string; status: string }> = [];
      (window as unknown as { __streamObs: typeof observations }).__streamObs = observations;
      const container = document.querySelector("[data-messages]");
      if (!container) return;
      const observer = new MutationObserver(() => {
        const bodies = [...container.querySelectorAll(".message--assistant .message-body")];
        const lastBody = bodies.at(-1);
        const badges = [...container.querySelectorAll("[data-run-badge]")];
        const lastBadge = badges.at(-1);
        if (lastBody && lastBadge) {
          observations.push({
            text: lastBody.textContent ?? "",
            status: lastBadge.textContent ?? "",
          });
        }
      });
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    });

    // 1. Slow stream: verify partial chunks arrive before terminal finished state
    await page.fill("#prompt-input", "[fixture:slow-stream] watch chunks");
    await page.click(".composer-submit");

    await page.locator('[data-run-badge]').first().waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const badge = document.querySelector("[data-run-badge]");
      return badge?.textContent?.trim() === "finished";
    });

    const partialCheck = await page.evaluate(() => {
      const obs = (window as unknown as { __streamObs: Array<{ text: string; status: string }> }).__streamObs;
      const sawPartialBeforeComplete = obs.some(
        (entry) =>
          entry.text.includes("Streaming response") &&
          !entry.text.includes("Chunk 2 complete."),
      );
      const finalText = document.querySelector(".message--assistant .message-body")?.textContent ?? "";
      return { sawPartialBeforeComplete, finalText };
    });
    assert.equal(partialCheck.sawPartialBeforeComplete, true, "expected partial output before complete output");
    assert.match(partialCheck.finalText, /Chunk 1 complete\./);
    assert.match(partialCheck.finalText, /Chunk 2 complete\./);

    // 2. Hostile Markdown (A-03): verify live streamed render AND reload
    await page.fill("#prompt-input", "[fixture:hostile-markdown]");
    await page.click(".composer-submit");

    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return badges.length === 2 && badges[1]?.textContent?.trim() === "finished";
    });

    const assertHostileMarkdownSafe = async (phase: string): Promise<void> => {
      const result = await page.evaluate(() => {
        const assistantBodies = [...document.querySelectorAll(".message--assistant .message-body")];
        const hostileBody = assistantBodies[1];
        const links = hostileBody ? [...hostileBody.querySelectorAll("a")] : [];
        return {
          xssFlag: (window as unknown as { __xss?: unknown }).__xss,
          scriptCount: hostileBody ? hostileBody.querySelectorAll("script").length : -1,
          imgCount: hostileBody ? hostileBody.querySelectorAll("img").length : -1,
          textContent: hostileBody?.textContent ?? "",
          hrefs: links.map((a) => a.getAttribute("href")),
        };
      });

      assert.equal(result.xssFlag, undefined, `${phase}: XSS flag must never be set`);
      assert.equal(result.scriptCount, 0, `${phase}: no <script> elements allowed`);
      assert.equal(result.imgCount, 0, `${phase}: no <img> elements allowed`);
      assert.match(result.textContent, /<script>window\.__xss = true;<\/script>/, `${phase}: raw script tag should render as escaped text`);
      assert.deepEqual(
        result.hrefs,
        ["https://example.com/docs", "http://example.com/status", "mailto:team@example.com"],
        `${phase}: only http, https, and mailto links may survive`,
      );
    };

    await assertHostileMarkdownSafe("live SSE stream");
    await page.reload({ waitUntil: "domcontentloaded" });
    await assertHostileMarkdownSafe("server-rendered reload");

    // 3. Blank prompt validation shows error without losing history
    await page.fill("#prompt-input", "   ");
    await page.click(".composer-submit");
    await page.locator("[data-form-error]").waitFor({ state: "visible" });
    assert.match((await page.locator("[data-form-error]").textContent()) ?? "", /empty/i);
    assert.equal(await page.locator(".message--assistant").count(), 2);

    // 4. Visible mid-run failure followed by queued FIFO recovery
    await page.fill("#prompt-input", "[fixture:fail-mid-run]");
    await page.click(".composer-submit");
    await page.fill("#prompt-input", "Recovery prompt after failure");
    await page.click(".composer-submit");

    await page.waitForFunction(() => {
      const badges = [...document.querySelectorAll("[data-run-badge]")];
      return (
        badges.length === 4 &&
        badges[2]?.textContent?.trim() === "failed" &&
        badges[3]?.textContent?.trim() === "finished"
      );
    });

    const failureErrorText = (await page.locator("[data-run-error]").nth(2).textContent()) ?? "";
    assert.match(failureErrorText, /\[REDACTED\]/);
    assert.doesNotMatch(failureErrorText, /ghp_/);

    const recoveryText = (await page.locator(".message--assistant .message-body").nth(3).textContent()) ?? "";
    assert.match(recoveryText, /Recovery prompt after failure/);

    // Reload preserves failed run, redacted error, and recovery output
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("[data-run-badge]").nth(2).textContent(), "failed");
    assert.equal(await page.locator("[data-run-badge]").nth(3).textContent(), "finished");
    assert.match((await page.locator("[data-run-error]").nth(2).textContent()) ?? "", /\[REDACTED\]/);
  });
});

test("Edge E2E: theme System OS reactivity, Light/Dark persistence, and cross-tab sync without reload", async () => {
  await runWithE2eHarness(async ({ url, page, context }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await signInAsStandin(page, url, "1001");
    await page.goto(url, { waitUntil: "domcontentloaded" });

    // System mode follows OS dark -> light -> dark without reload
    assert.equal(await page.evaluate(() => document.documentElement.dataset.themePref), "system");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");

    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");

    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");

    // Explicit Light persists across reload even while OS prefers dark
    await page.locator("[data-avatar-menu] summary").click();
    await page.click('[data-theme-option="light"]');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    assert.equal(await page.evaluate(() => localStorage.getItem("archon-lite-theme")), "light");

    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.themePref), "light");

    // Open second tab and verify cross-tab sync via storage event WITHOUT reload
    const tab2 = await context.newPage();
    await tab2.goto(url, { waitUntil: "domcontentloaded" });
    assert.equal(await tab2.evaluate(() => document.documentElement.dataset.theme), "light");

    // Mark tab2 with a runtime sentinel to prove it did NOT reload
    await tab2.evaluate(() => {
      (window as unknown as { __noReloadSentinel: string }).__noReloadSentinel = "alive";
    });

    await page.locator("[data-avatar-menu] summary").click();
    await page.click('[data-theme-option="dark"]');
    await tab2.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.equal(
      await tab2.evaluate(() => (window as unknown as { __noReloadSentinel: string }).__noReloadSentinel),
      "alive",
      "tab2 must sync theme without reloading",
    );

    await tab2.close();
  });
});

test("Edge E2E: v0.2 disconnect durability, Waiting/Answer + stale conflict, and Stop/FIFO/Resume", async () => {
  await runWithE2eHarness(async ({ url, context, page }) => {
    await signInAsStandin(page, url, "1001");
    await runDisconnectDurabilityJourney({ url, context, page });
    await runWaitingAnswerAndConflictJourney({ url, context, page });
    await runStopFifoAndResumeJourney({ url, context, page });
  });
});

test("Edge E2E: M-06 multi-user Alice & Bob turn handoff, live SSE, actor-correct controls, and bookmarked Home filters/sorts", async () => {
  await runWithE2eHarness(
    async ({ url, page: alicePage }) => {
      const bobProfileDir = createVerifiedDisposableProfileDir();
      let bobContext;
      try {
        bobContext = await chromium.launchPersistentContext(bobProfileDir, {
          channel: "msedge",
          headless: true,
          viewport: { width: 1280, height: 800 },
        });
        const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());
        await runAuthoredMultiUserJourney({ url, alicePage, bobPage });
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

test("Edge E2E: M-09 Alice v1.0 §6 decision workflow, shared Memory, deduplicated agent note, and split-secret redaction on 127.0.0.1:4301", async () => {
  await runWithE2eHarness(
    async ({ url, port, page: alicePage }) => {
      assert.equal(port, E2E_DEFAULT_PORT, "must bind to design endpoint 127.0.0.1:4301");
      const bobProfileDir = createVerifiedDisposableProfileDir();
      let bobContext;
      try {
        bobContext = await chromium.launchPersistentContext(bobProfileDir, {
          channel: "msedge",
          headless: true,
          viewport: { width: 1280, height: 800 },
        });
        const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());
        await runAliceDecisionAndRedactionJourney({ url, alicePage, bobPage });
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
    { port: E2E_DEFAULT_PORT, admittedGithubIds: "1001,1002" },
  );
});

test("Edge E2E: M-11 Bob worktree edit survives Stop/Resume + simulated container removal with redacted stdout (ARCHON_DEVCONTAINER_RUNNER=standin)", async () => {
  await runWithE2eHarness(
    async ({ url, worktreesDir, page }) => {
      const { runId } = await runBobWorkspaceSurvivesStopAndResumeJourney({
        url,
        bobPage: page,
        sleepCmd: "sleep",
        testCmd: "test-file",
        onWhileRunning: async ({ runId: activeRunId }) => {
          const editFile = path.join(worktreesDir, activeRunId, "notes", "bob-edit.txt");
          assert.equal(fs.existsSync(editFile), true, "Bob's worktree edit must exist on disk while running");
          const diskContent = fs.readFileSync(editFile, "utf8");
          assert.match(diskContent, /bob-surviving-edit-v1/);
        },
        onAfterStoppedBeforeResume: async ({ runId: stoppedRunId }) => {
          // Verify edit survives Stop and simulated container disposal before Resume,
          // and append a raw synthetic secret so the resumed container's stdout proves C-07 redaction.
          const editFile = path.join(worktreesDir, stoppedRunId, "notes", "bob-edit.txt");
          assert.equal(fs.existsSync(editFile), true, "Bob's worktree edit must survive Stop before Resume");
          fs.appendFileSync(
            editFile,
            "\nruntime_secret=ghp_999988887777666655554444333322221111\n",
            "utf8",
          );
        },
      });

      // Verify resumed run used a fresh container (seq 2 after seq 1 was removed on Stop)
      const bodyText = (await page.locator(".message--assistant .message-body").first().textContent()) ?? "";
      assert.match(
        bodyText,
        new RegExp(`c3-dev-${runId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 32)}-2`),
        "resumed test must run in a fresh container instance (-2) after container -1 removal",
      );
    },
    { admittedGithubIds: "1001,1002", devContainerRunner: "standin" },
  );
});

test("Edge E2E: M-11 dev container startup failure transitions run to blocked in UI with zero host fallback (ARCHON_DEVCONTAINER_RUNNER=standin)", async () => {
  await runWithE2eHarness(
    async ({ url, worktreesDir, page }) => {
      const { runId } = await runWorkspaceStartupFailureJourney({ url, bobPage: page });
      // Confirm no fallback marker or unexpected execution occurred inside the run worktree
      const worktreeDir = path.join(worktreesDir, runId);
      assert.equal(
        fs.existsSync(path.join(worktreeDir, "host-fallback-marker.txt")),
        false,
        "host fallback must never execute",
      );
    },
    {
      admittedGithubIds: "1001,1002",
      devContainerRunner: "standin",
      devContainerStandinFail: true,
    },
  );
});

test("Edge E2E: forced harness failure exits nonzero, leaves zero leaked resources, and permits immediate clean rerun", async () => {
  const port = await findAvailableE2ePort();

  const probeResult = await new Promise<{
    exitCode: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    const child = spawn(process.execPath, [FORCED_FAILURE_PROBE], {
      env: { ...process.env, E2E_FORCE_FAIL_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });

  assert.notEqual(probeResult.exitCode, 0, "forced failure must exit nonzero");
  assert.match(probeResult.stderr, /FORCED_E2E_HARNESS_FAILURE/);

  const match = /PROBE_INFO=(\{.*\})/.exec(probeResult.stdout);
  assert.ok(match && match[1], "probe must report port and profileDir before forced failure");
  const info = JSON.parse(match[1]) as { port: number; profileDir: string };
  assert.equal(info.port, port);
  assert.equal(fs.existsSync(info.profileDir), false, "temporary Edge profile directory must be deleted on failure");
  assert.equal(await isPortFree(E2E_HOST, port), true, "server port must be released on failure");

  // Immediate clean rerun on the exact same port must succeed
  await runWithE2eHarness(
    async ({ url, page }) => {
      await signInAsStandin(page, url, "1001");
      assert.equal(await page.locator("#new-session-heading").textContent(), "Sessions");
    },
    { port },
  );
});

test("Edge E2E: M-13 PR lifecycle UI (PRs dropdown, red worst-state dot, filtered Home SSE, 3-attempt repair budget + 4th-failure blocked)", async () => {
  await runWithE2eHarness(
    async ({ url, page: alicePage }) => {
      const bobProfileDir = createVerifiedDisposableProfileDir();
      const bobContext = await chromium.launchPersistentContext(bobProfileDir, {
        channel: "msedge",
        headless: true,
        viewport: { width: 1280, height: 800 },
      });
      try {
        const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());
        await runPrLifecycleAndDropdownJourney({
          url,
          alicePage,
          bobContext,
          bobPage,
        });
      } finally {
        await bobContext.close();
        await removeDirWithRetries(bobProfileDir);
      }
    },
    { admittedGithubIds: "1001,1002", devContainerRunner: "standin" },
  );
});

test("Edge E2E: M-13 Files panel & safe new-tab viewer (collision renaming, MD/HTML/code/image, sandbox zero remote loads + new-tab link, .bin/traversal 404)", async () => {
  // Start a local HTTP request observer on loopback to verify HTML sandbox blocks ALL automatic remote loads
  // and that clicked links open in a new tab with no opener and no referrer.
  const probeHits: string[] = [];
  const probeServer = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/";
    if (reqUrl.startsWith("/external-target")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body><p id=\"ext-ok\">External Target OK</p></body></html>");
      return;
    }
    probeHits.push(reqUrl);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("probe-hit");
  });

  await new Promise<void>((resolve) => probeServer.listen(0, E2E_HOST, () => resolve()));
  const probeAddr = probeServer.address();
  assert.ok(probeAddr && typeof probeAddr !== "string");
  const probeBaseUrl = `http://${E2E_HOST}:${probeAddr.port}`;

  try {
    await runWithE2eHarness(
      async ({ url, port, page: alicePage }) => {
        const bobProfileDir = createVerifiedDisposableProfileDir();
        const bobContext = await chromium.launchPersistentContext(bobProfileDir, {
          channel: "msedge",
          headless: true,
          viewport: { width: 1280, height: 800 },
        });
        try {
          const bobPage = bobContext.pages()[0] ?? (await bobContext.newPage());
          const { sessionId } = await runFilesPanelAndSafeViewerJourney({
            url,
            alicePage,
            bobContext,
            bobPage,
            probeUrl: `${probeBaseUrl}/probe`,
            linkTargetUrl: `${probeBaseUrl}/external-target`,
            getProbeHits: () => [...probeHits],
          });

          // Also verify raw un-normalized literal ../../secrets over HTTP returns 404
          const cookies = await bobContext.cookies(url);
          const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
          const rawTraversalStatus = await new Promise<number>((resolve, reject) => {
            const req = http.request(
              {
                host: E2E_HOST,
                port,
                method: "GET",
                path: `/sessions/${sessionId}/files/../../secrets`,
                headers: { Cookie: cookieHeader },
              },
              (res) => {
                res.resume();
                res.on("end", () => resolve(res.statusCode ?? 0));
              },
            );
            req.on("error", reject);
            req.end();
          });
          assert.equal(rawTraversalStatus, 404, "Literal ../../secrets must return 404");
        } finally {
          await bobContext.close();
          await removeDirWithRetries(bobProfileDir);
        }
      },
      { admittedGithubIds: "1001,1002", devContainerRunner: "standin" },
    );
  } finally {
    await new Promise<void>((resolve) => probeServer.close(() => resolve()));
  }
});
