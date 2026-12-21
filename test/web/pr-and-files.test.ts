import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTestApp, signInTestMember } from "../helpers/test-app.ts";
import {
  HTML_SANDBOX_POLICY,
  HTML_SRCDOC_CSP,
  RAW_IMAGE_CSP,
} from "../../src/web/viewer.ts";

function rawHttpGet(
  host: string,
  port: number,
  rawPath: string,
  cookie?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host,
        port,
        method: "GET",
        path: rawPath,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function waitFor<T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val !== undefined) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

test("C-01 Files panel & safe new-tab viewer: admission, traversal 404, unredacted MD/HTML/code/image, sandbox & CSP", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-web-files-"));
  const app = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_WORKTREES_DIR: path.join(tmpRoot, "worktrees"),
      ARCHON_ARTIFACTS_DIR: path.join(tmpRoot, "artifacts"),
    },
  });

  try {
    const address = await app.start();
    const aliceCookie = (await signInTestMember(app.identity, "1001")).cookie;
    const bobCookie = (await signInTestMember(app.identity, "1002")).cookie;

    // Create session as Alice
    const alice = { githubId: "1001", login: "alice" };
    const bob = { githubId: "1002", login: "bob" };
    const created = await app.sessions.createSession(alice, { title: "Artifact Viewer Test" });

    // Run Alice artifact fixture
    const run1 = await app.sessions.submitPrompt(
      created.id,
      alice,
      '[fixture:artifacts] set="alice"',
    );
    await waitFor(async () => {
      const s = await app.sessions.getSession(created.id);
      return s.runs.find((r) => r.id === run1.run.id && r.status === "finished");
    });

    // Claim turn as Bob and run colliding artifact fixture
    await app.sessions.claimTurn(created.id, bob);
    const run2 = await app.sessions.submitPrompt(
      created.id,
      bob,
      '[fixture:artifacts] set="bob"',
    );
    await waitFor(async () => {
      const s = await app.sessions.getSession(created.id);
      return s.runs.find((r) => r.id === run2.run.id && r.status === "finished");
    });

    const linked = await app.sessions.createSession(bob, { title: "Linked artifact session" });
    const linkedRun = await app.sessions.submitPrompt(linked.id, bob, '[fixture:artifacts] set="bob"');
    await waitFor(async () => (await app.sessions.getSession(linked.id)).runs.find((run) => run.id === linkedRun.run.id && run.status === "finished"));
    const sourceRun = (await app.sessions.getSession(created.id)).runs.find((run) => run.id === run1.run.id)!;
    const linkedPath = `/sessions/${linked.id}/files/report.md`;
    fs.appendFileSync(path.join(tmpRoot, "artifacts", sourceRun.sdkSessionId!, "files", "report.md"), `\n[Other session report](${address.url}${linkedPath})\n`);
    const sourceViewer = await fetch(`${address.url}/sessions/${created.id}/files/report.md`, { headers: { Cookie: aliceCookie } });
    const sourceHtml = await sourceViewer.text();
    assert.ok(sourceHtml.includes(`href="${address.url}${linkedPath}"`));
    assert.match(sourceHtml, /Other session report/);
    const targetViewer = await fetch(`${address.url}${linkedPath}`, { headers: { Cookie: aliceCookie } });
    assert.equal(targetViewer.status, 200, "an admitted member can follow a cross-session artifact link");
    const anonymousTarget = await fetch(`${address.url}${linkedPath}`, { redirect: "manual" });
    assert.equal(anonymousTarget.status, 401);

    // Session page renders Files panel with collision-renamed report-2.md, hover metadata, new-tab links, and unlinked archive.bin
    const pageRes = await fetch(`${address.url}/sessions/${created.id}`, {
      headers: { Cookie: bobCookie },
    });
    assert.equal(pageRes.status, 200);
    const pageHtml = await pageRes.text();
    assert.ok(pageHtml.includes('data-pr-dropdown hidden'), "0 PRs hides PR dropdown");
    assert.ok(pageHtml.includes('data-artifact-link="report.md"'));
    assert.ok(pageHtml.includes('data-artifact-link="report-2.md"'));
    assert.ok(pageHtml.includes('data-artifact-author="alice"'));
    assert.ok(pageHtml.includes('data-artifact-author="bob"'));
    assert.ok(pageHtml.includes('data-files-directory="src/"'), "initial folders need stable keys for refresh state");
    assert.ok(pageHtml.includes('target="_blank" rel="noopener noreferrer"'));
    assert.ok(pageHtml.includes('data-artifact-unlinked="archive.bin"'));
    assert.ok(!pageHtml.includes('data-artifact-link="archive.bin"'), ".bin must be unlinked");

    // 1. Unauthenticated requests to viewer/files return 401
    const unauthViewer = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/report.md`,
    );
    assert.equal(unauthViewer.status, 401);
    const unauthRaw = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/pixel.png?raw=1`,
    );
    assert.equal(unauthRaw.status, 401);

    // 2. Markdown viewer: unredacted secret, A-03 safe Markdown, Preview/Code toggle
    const mdRes = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/report.md`,
      bobCookie,
    );
    assert.equal(mdRes.status, 200);
    assert.ok(
      mdRes.body.includes("ghp_ALICEARTIFACTUNREDACTED1234567890AB"),
      "Markdown artifact must be served unredacted",
    );
    assert.ok(mdRes.body.includes('data-viewer-tab="preview"'));
    assert.ok(mdRes.body.includes('data-viewer-tab="code"'));
    assert.ok(!mdRes.body.includes("<script>window.__mdViewerXss"), "Raw script tag must be escaped");
    assert.ok(mdRes.body.includes("https://example.com/docs"));

    // 3. HTML viewer: exact two-token sandbox, strict CSP, rewritten links, Preview/Code toggle
    const htmlRes = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/preview.html`,
      bobCookie,
    );
    assert.equal(htmlRes.status, 200);
    assert.ok(
      htmlRes.body.includes(`sandbox="${HTML_SANDBOX_POLICY}"`),
      "HTML iframe must use exact two-token sandbox",
    );
    assert.ok(!htmlRes.body.includes("allow-scripts"));
    assert.ok(!htmlRes.body.includes("allow-same-origin"));
    assert.ok(!htmlRes.body.includes("allow-forms"));
    assert.ok(!htmlRes.body.includes("allow-top-navigation"));
    assert.ok(
      htmlRes.body.includes(HTML_SRCDOC_CSP.replace(/'/g, "&#39;")),
      "srcdoc must include strict CSP blocking remote loads",
    );
    assert.ok(
      htmlRes.body.includes("target=&quot;_blank&quot; rel=&quot;noopener noreferrer&quot;"),
      "HTML preview links must be rewritten with target=_blank rel=noopener noreferrer",
    );

    // 4. Code viewer: HTML-escaped syntax highlighting
    const codeRes = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/src/example.ts`,
      bobCookie,
    );
    assert.equal(codeRes.status, 200);
    assert.ok(codeRes.body.includes('class="hl-kw"'));
    assert.ok(codeRes.body.includes("&lt;script&gt;"));
    assert.ok(!codeRes.body.includes("<script>window.__codeXss"));

    // 5. Image viewer & ?raw=1 headers (PNG & SVG)
    for (const [imgPath, expectedMime] of [
      ["pixel.png", "image/png"],
      ["diagram.svg", "image/svg+xml"],
    ] as const) {
      const imgPage = await rawHttpGet(
        address.host,
        address.port,
        `/sessions/${created.id}/files/${imgPath}`,
        bobCookie,
      );
      assert.equal(imgPage.status, 200);
      assert.ok(imgPage.body.includes(`/sessions/${created.id}/files/${imgPath}?raw=1`));

      const rawImg = await rawHttpGet(
        address.host,
        address.port,
        `/sessions/${created.id}/files/${imgPath}?raw=1`,
        bobCookie,
      );
      assert.equal(rawImg.status, 200);
      assert.equal(rawImg.headers["content-type"], expectedMime);
      assert.equal(rawImg.headers["content-security-policy"], RAW_IMAGE_CSP);
      assert.equal(rawImg.headers["x-content-type-options"], "nosniff");
    }

    // 6. ?raw=1 on non-images & binary returns 404
    for (const blockedRaw of ["report.md?raw=1", "preview.html?raw=1", "archive.bin?raw=1"]) {
      const res = await rawHttpGet(
        address.host,
        address.port,
        `/sessions/${created.id}/files/${blockedRaw}`,
        bobCookie,
      );
      assert.equal(res.status, 404, `Expected 404 for ${blockedRaw}`);
    }

    // 7. Traversal, encoded traversal, NUL, .git, binary, and out-of-map return 404
    for (const badPath of [
      "archive.bin",
      "../../secrets",
      "%2e%2e/secrets",
      "%2e%2e%2fsecrets",
      "src/../../secrets",
      "report.md%00.txt",
      ".git/HEAD",
      "does-not-exist.md",
    ]) {
      const res = await rawHttpGet(
        address.host,
        address.port,
        `/sessions/${created.id}/files/${badPath}`,
        bobCookie,
      );
      assert.equal(res.status, 404, `Expected 404 for ${badPath}`);
    }

    // 8. Revoking Bob blocks his viewer & files access with 403
    await app.identity.revokeAdmission("1001", "1002");
    const revokedViewer = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/report.md`,
      bobCookie,
    );
    assert.equal(revokedViewer.status, 403);
    const revokedList = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files`,
      bobCookie,
    );
    assert.equal(revokedList.status, 403);

    // Alice still has access
    const aliceStillOk = await rawHttpGet(
      address.host,
      address.port,
      `/sessions/${created.id}/files/report-2.md`,
      aliceCookie,
    );
    assert.equal(aliceStillOk.status, 200);
    assert.ok(aliceStillOk.body.includes("BOB_UNREDACTED_ARTIFACT_SECRET"));
  } finally {
    await app.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("C-01 PRs (n) dropdown, worst-state dot, Home PR marks, and Home /events SSE + revocation", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-web-prs-"));
  const app = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_WORKTREES_DIR: path.join(tmpRoot, "worktrees"),
    },
  });

  try {
    const address = await app.start();
    const aliceCookie = (await signInTestMember(app.identity, "1001")).cookie;
    const bobCookie = (await signInTestMember(app.identity, "1002")).cookie;

    const alice = { githubId: "1001", login: "alice" };
    const created = await app.sessions.createSession(alice, { title: "Multi-PR Session" });

    // Open Home SSE stream as Bob
    const homeSseController = new AbortController();
    const homeSseRes = await fetch(`${address.url}/events`, {
      headers: { Cookie: bobCookie },
      signal: homeSseController.signal,
    });
    assert.equal(homeSseRes.status, 200);
    const reader = homeSseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const pump = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
        }
      } catch {
        // Expected on abort/close
      }
    })();

    // Open 3 PRs in the same session: PR #1 approved, PR #2 open, PR #3 ci_failed
    const run1 = await app.sessions.submitPrompt(
      created.id,
      alice,
      '[fixture:pr-workflow] repo="acme/demo" branch="feat/pr-1" title="First PR" sha="1111111111111111111111111111111111111111"',
    );
    await waitFor(async () => {
      const prs = await app.sessions.listSessionPullRequests(created.id);
      return prs.find((p) => p.branch === "feat/pr-1" && p.prNumber !== null);
    });
    await app.sessions.stopRun(created.id, run1.run.id, alice);

    const run2 = await app.sessions.submitPrompt(
      created.id,
      alice,
      '[fixture:pr-workflow] repo="acme/demo" branch="feat/pr-2" title="Second PR" sha="2222222222222222222222222222222222222222"',
    );
    await waitFor(async () => {
      const prs = await app.sessions.listSessionPullRequests(created.id);
      return prs.find((p) => p.branch === "feat/pr-2" && p.prNumber !== null);
    });
    await app.sessions.stopRun(created.id, run2.run.id, alice);

    const run3 = await app.sessions.submitPrompt(
      created.id,
      alice,
      '[fixture:pr-workflow] repo="acme/demo" branch="feat/pr-3" title="Third Failing PR" sha="3333333333333333333333333333333333333333"',
    );
    const pr3 = await waitFor(async () => {
      const prs = await app.sessions.listSessionPullRequests(created.id);
      return prs.find((p) => p.branch === "feat/pr-3" && p.prNumber !== null);
    });

    // Drive 4 failures via test-only standinGithub double to exhaust the 3-attempt repair budget -> blocked
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await app.standinGithub.setPullRequestState({
        repo: "acme/demo",
        prNumber: pr3.prNumber!,
        status: "ci_failed",
        checksPassed: false,
        feedbackSummary: `Unit tests failed attempt ${attempt}`,
      });
      if (attempt < 4) {
        await waitFor(async () => {
          const prs = await app.sessions.listSessionPullRequests(created.id);
          return prs.find(
            (p) =>
              p.prNumber === pr3.prNumber &&
              p.repairAttempts >= attempt &&
              p.status === "open",
          );
        });
      }
    }

    // Home SSE stream received live pr.updated with ci_failed and blocked
    await waitFor(() =>
      sseBuffer.includes("event: pr.updated") &&
      sseBuffer.includes('"ci_failed"') &&
      sseBuffer.includes('"blocked"')
        ? true
        : undefined,
    );

    // Session page shows PRs (3) with red worst-state dot, external links, and blocked run guidance
    const sessionRes = await fetch(`${address.url}/sessions/${created.id}`, {
      headers: { Cookie: aliceCookie },
    });
    assert.equal(sessionRes.status, 200);
    const sessionHtml = await sessionRes.text();
    assert.ok(sessionHtml.includes("PRs (3)"), "Expected PRs (3) in header");
    assert.ok(sessionHtml.includes('data-pr-dot-color="red"'), "1 failing among 3 must show red dot");
    assert.ok(sessionHtml.includes('data-pr-worst-state="ci_failed"'));
    assert.ok(sessionHtml.includes("acme/demo#3"));
    assert.ok(sessionHtml.includes('target="_blank" rel="noopener noreferrer"'));
    assert.ok(
      sessionHtml.includes("Automatic PR repair budget exhausted (3/3 attempts used)"),
      "4th failure must block run with actionable guidance",
    );

    // Home page shows compact PR marks on the session row
    const homeRes = await fetch(`${address.url}/`, { headers: { Cookie: aliceCookie } });
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('data-pr-status="ci_failed"'));
    assert.ok(homeHtml.includes("#3 ci_failed"));

    // A Home tab can connect after PR events were emitted (including reconnect
    // after a network gap). Seed from durable current records, not future events.
    const snapshotController = new AbortController();
    const snapshotResponse = await fetch(`${address.url}/events`, {
      headers: { Cookie: aliceCookie },
      signal: snapshotController.signal,
    });
    try {
      const snapshotReader = snapshotResponse.body!.getReader();
      const snapshotChunk = await snapshotReader.read();
      const snapshotText = new TextDecoder().decode(snapshotChunk.value);
      assert.match(snapshotText, /event: home\.snapshot/);
      assert.ok(snapshotText.includes(pr3.intentId));
      assert.ok(snapshotText.includes('"ci_failed"'));
    } finally {
      snapshotController.abort();
    }

    // Revoke Bob -> Home /events stream closes cleanly and rejects reconnect with 403
    await app.identity.revokeAdmission("1001", "1002");
    await waitFor(() => undefined, 150).catch(() => {});
    const reconnect = await fetch(`${address.url}/events`, { headers: { Cookie: bobCookie } });
    assert.equal(reconnect.status, 403);

    homeSseController.abort();
    await pump;
    await app.sessions.stopRun(created.id, run3.run.id, alice).catch(() => {});
  } finally {
    await app.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
