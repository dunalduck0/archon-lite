import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { buildSessionArtifactMap } from "../../src/sessions/artifacts.ts";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

const ALICE = { githubId: "gh-alice", login: "alice" };
const BOB = { githubId: "gh-bob", login: "bob" };

test("C-02 allocated artifact names survive late earlier-run files, deletion and a new process", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archon-artifact-names-"));
  const runs = [
    { id: "run-a", sdkSessionId: "sdk-a", authorId: "alice", authorLogin: "alice" },
    { id: "run-b", sdkSessionId: "sdk-b", authorId: "bob", authorLogin: "bob" },
  ];
  const aliceFiles = path.join(root, "sdk-a", "files");
  const bobFiles = path.join(root, "sdk-b", "files");
  try {
    fs.mkdirSync(aliceFiles, { recursive: true });
    fs.mkdirSync(bobFiles, { recursive: true });
    fs.writeFileSync(path.join(bobFiles, "report.md"), "Bob original");
    const first = buildSessionArtifactMap(runs, root);
    assert.equal(first.get("report.md")?.entry.authorId, "bob");
    // An earlier run may continue creating artifacts after the first list.
    fs.writeFileSync(path.join(aliceFiles, "report.md"), "Alice late");
    const late = buildSessionArtifactMap(runs, root);
    assert.equal(late.get("report.md")?.entry.authorId, "bob", "an allocated URL must never change owner");
    assert.equal(late.get("report-2.md")?.entry.authorId, "alice");
    fs.unlinkSync(path.join(bobFiles, "report.md"));
    assert.equal(buildSessionArtifactMap(runs, root).get("report-2.md")?.entry.authorId, "alice");
    fs.writeFileSync(path.join(bobFiles, "report-2.md"), "Bob new");
    assert.equal(buildSessionArtifactMap(runs, root).get("report-2-2.md")?.entry.authorId, "bob");
    fs.writeFileSync(path.join(bobFiles, "report.md"), "Bob restored");

    const moduleUrl = new URL("../../src/sessions/artifacts.ts", import.meta.url).href;
    const restarted = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import {buildSessionArtifactMap} from ${JSON.stringify(moduleUrl)};
       console.log(JSON.stringify([...buildSessionArtifactMap(${JSON.stringify(runs)}, ${JSON.stringify(root)})]
         .map(([name, value]) => [name, value.entry.authorId])));`,
    ], { encoding: "utf8" });
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.deepEqual(JSON.parse(restarted.stdout), [
      ["report-2.md", "alice"], ["report-2-2.md", "bob"], ["report.md", "bob"],
    ]);
    assert.equal([...late.keys()].some((name) => name.includes(".archon")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("C-02 artifact name metadata rejects escaping directories and corrupt allocations instead of renaming URLs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archon-artifact-metadata-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "archon-artifact-outside-"));
  const metadata = path.join(root, ".archon-artifact-names");
  const runs = [{ id: "run", sdkSessionId: "sdk", authorId: "alice", authorLogin: "alice" }];
  try {
    fs.mkdirSync(path.join(root, "sdk", "files"), { recursive: true });
    fs.writeFileSync(path.join(root, "sdk", "files", "report.md"), "report");
    fs.symlinkSync(outside, metadata, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => buildSessionArtifactMap(runs, root), /metadata directory/);
    assert.deepEqual(fs.readdirSync(outside), [], "metadata must never be written through an escaping junction");
    fs.unlinkSync(metadata);
    assert.equal(buildSessionArtifactMap(runs, root).get("report.md")?.entry.authorId, "alice");
    const manifest = path.join(metadata, fs.readdirSync(metadata)[0]!);
    const valid = fs.readFileSync(manifest, "utf8");
    for (const corrupt of [
      "{",
      "{}",
      JSON.stringify([["source", "../escape.md"]]),
      JSON.stringify([["source", "one.md"], ["source", "two.md"]]),
      JSON.stringify([["one", "report.md"], ["two", "report.md"]]),
    ]) {
      fs.writeFileSync(manifest, corrupt);
      assert.throws(() => buildSessionArtifactMap(runs, root));
      assert.equal(fs.readFileSync(manifest, "utf8"), corrupt, "corruption must not be overwritten");
    }
    fs.writeFileSync(manifest, valid);
    assert.equal(buildSessionArtifactMap(runs, root).get("report.md")?.entry.authorId, "alice");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

async function waitForRunStatus(
  sessions: ReturnType<typeof createSessionStore>,
  sessionId: string,
  runId: string,
  expected: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await sessions.getSession(sessionId);
    const run = snap.runs.find((r) => r.id === runId);
    if (run?.status === expected) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for run ${runId} to reach status ${expected}`);
}

async function createTestIdentity() {
  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    admittedGithubIds: [ALICE.githubId, BOB.githubId],
    ownerGithubId: ALICE.githubId,
    cookieSecret: "test-artifact-secret-0123456789abcdef",
  });
  await identity.migrate();
  await identity.setCredential(ALICE.githubId, "copilotToken", "alice-token");
  await identity.setCredential(BOB.githubId, "copilotToken", "bob-token");
  return identity;
}

test("C-02 artifacts: default <worktreesDir>/copilot-homes/<authorId>/session-state root, collision renaming, hover metadata, classification, unredacted reads, and strict confinement", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-artifacts-default-"));
  const worktreesDir = path.join(tmpRoot, "worktrees");
  const outsideDir = path.join(tmpRoot, "outside-secret");
  fs.mkdirSync(worktreesDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "secrets.txt"), "TOP_SECRET_OUTSIDE", "utf8");

  const identity = await createTestIdentity();
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({
    adapter,
    identity,
    worktreesDir,
  });

  try {
    const created = await sessions.createSession(ALICE, { title: "Artifact Merge Test" });
    const run1 = await sessions.submitPrompt(
      created.id,
      ALICE,
      '[fixture:artifacts] set="alice"',
    );
    await waitForRunStatus(sessions, created.id, run1.run.id, "finished");

    // Claim turn as Bob and generate colliding report.md
    await sessions.claimTurn(created.id, BOB);
    const run2 = await sessions.submitPrompt(
      created.id,
      BOB,
      '[fixture:artifacts] set="bob"',
    );
    await waitForRunStatus(sessions, created.id, run2.run.id, "finished");

    const snap = await sessions.getSession(created.id);
    const aliceRun = snap.runs.find((r) => r.id === run1.run.id)!;
    const bobRun = snap.runs.find((r) => r.id === run2.run.id)!;
    assert.ok(aliceRun.sdkSessionId, "Alice run should bind sdkSessionId");
    assert.ok(bobRun.sdkSessionId, "Bob run should bind sdkSessionId");
    assert.notEqual(aliceRun.sdkSessionId, bobRun.sdkSessionId);

    // Plant a file inside Alice's worktree and a .git file — neither must ever appear in artifacts!
    if (aliceRun.worktreePath) {
      fs.writeFileSync(
        path.join(aliceRun.worktreePath, "worktree-internal.txt"),
        "WORKTREE_ONLY",
        "utf8",
      );
    }

    // Plant an escaping directory junction / symlink AND a .git directory inside Alice's per-author SDK files dir
    const aliceFilesDir = path.join(
      worktreesDir,
      "copilot-homes",
      ALICE.githubId,
      "session-state",
      aliceRun.sdkSessionId!,
      "files",
    );
    const bobFilesDir = path.join(
      worktreesDir,
      "copilot-homes",
      BOB.githubId,
      "session-state",
      bobRun.sdkSessionId!,
      "files",
    );
    assert.ok(fs.existsSync(path.join(aliceFilesDir, "report.md")));
    assert.ok(fs.existsSync(path.join(bobFilesDir, "report.md")));
    fs.mkdirSync(path.join(aliceFilesDir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(aliceFilesDir, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");

    const escapeLink = path.join(aliceFilesDir, "escape-link");
    try {
      fs.symlinkSync(
        outsideDir,
        escapeLink,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch {
      // Ignore if symlink/junction creation is restricted in environment.
    }

    // List merged virtual artifact tree
    const artifacts = await sessions.listSessionArtifacts(created.id);
    const byPath = new Map(artifacts.map((a) => [a.virtualPath, a]));

    // Alice's files
    assert.ok(byPath.has("report.md"), "Alice report.md present");
    assert.ok(byPath.has("preview.html"), "Alice preview.html present");
    assert.ok(byPath.has("src/example.ts"), "Alice src/example.ts present");
    assert.ok(byPath.has("pixel.png"), "Alice pixel.png present");
    assert.ok(byPath.has("diagram.svg"), "Alice diagram.svg present");
    assert.ok(byPath.has("archive.bin"), "Alice archive.bin present");

    // Bob's colliding report.md deterministically renamed to report-2.md
    assert.ok(byPath.has("report-2.md"), "Bob colliding report.md renamed to report-2.md");
    assert.ok(byPath.has("notes.txt"), "Bob notes.txt present");

    // Hover metadata & classification
    const aliceReport = byPath.get("report.md")!;
    assert.equal(aliceReport.kind, "markdown");
    assert.equal(aliceReport.viewable, true);
    assert.equal(aliceReport.authorId, ALICE.githubId);
    assert.equal(aliceReport.authorLogin, ALICE.login);
    assert.equal(aliceReport.runId, aliceRun.id);
    assert.ok(Date.parse(aliceReport.modifiedAt) > 0);

    const bobReport = byPath.get("report-2.md")!;
    assert.equal(bobReport.originalPath, "report.md");
    assert.equal(bobReport.authorId, BOB.githubId);
    assert.equal(bobReport.authorLogin, BOB.login);
    assert.equal(bobReport.runId, bobRun.id);

    assert.equal(byPath.get("preview.html")!.kind, "html");
    assert.equal(byPath.get("src/example.ts")!.kind, "code");
    assert.equal(byPath.get("pixel.png")!.kind, "image");
    assert.equal(byPath.get("diagram.svg")!.kind, "image");
    assert.equal(byPath.get("archive.bin")!.kind, "other");
    assert.equal(byPath.get("archive.bin")!.viewable, false);

    // Confinement: worktree files, .git/, and escaping junction/symlink must NEVER appear
    assert.equal(byPath.has("worktree-internal.txt"), false);
    assert.equal(byPath.has(".git/HEAD"), false);
    assert.equal(byPath.has("escape-link/secrets.txt"), false);

    // Unredacted reads for viewable artifacts
    const resolvedAliceReport = await sessions.resolveSessionArtifact(created.id, "report.md");
    assert.ok(resolvedAliceReport !== null);
    assert.ok(
      resolvedAliceReport.text!.includes("ghp_ALICEARTIFACTUNREDACTED1234567890AB"),
      "Artifact content must be served unredacted",
    );

    const resolvedBobReport = await sessions.resolveSessionArtifact(created.id, "report-2.md");
    assert.ok(resolvedBobReport !== null);
    assert.ok(
      resolvedBobReport.text!.includes("token=BOB_UNREDACTED_ARTIFACT_SECRET"),
      "Colliding artifact resolves to Bob's unredacted content",
    );

    // Non-viewable binary, traversal, NUL, .git, and escaping paths return null
    assert.equal(await sessions.resolveSessionArtifact(created.id, "archive.bin"), null);
    assert.equal(await sessions.resolveSessionArtifact(created.id, "../../secrets.txt"), null);
    assert.equal(await sessions.resolveSessionArtifact(created.id, "%2e%2e/secrets.txt"), null);
    assert.equal(await sessions.resolveSessionArtifact(created.id, "report.md\0.txt"), null);
    assert.equal(await sessions.resolveSessionArtifact(created.id, ".git/HEAD"), null);
    assert.equal(await sessions.resolveSessionArtifact(created.id, "escape-link/secrets.txt"), null);
    assert.equal(await sessions.resolveSessionArtifact(created.id, "nonexistent.md"), null);
  } finally {
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("C-02 artifacts: explicit ARCHON_ARTIFACTS_DIR override takes precedence over worktreesDir", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-artifacts-override-"));
  const worktreesDir = path.join(tmpRoot, "worktrees");
  const artifactsDir = path.join(tmpRoot, "custom-artifacts");
  fs.mkdirSync(worktreesDir, { recursive: true });
  fs.mkdirSync(artifactsDir, { recursive: true });

  const identity = await createTestIdentity();
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({
    adapter,
    identity,
    worktreesDir,
    artifactsDir,
  });

  try {
    const created = await sessions.createSession(ALICE, { title: "Override Root" });
    const run1 = await sessions.submitPrompt(
      created.id,
      ALICE,
      '[fixture:artifacts] set="bob"',
    );
    await waitForRunStatus(sessions, created.id, run1.run.id, "finished");

    const artifacts = await sessions.listSessionArtifacts(created.id);
    assert.equal(artifacts.length, 2);
    assert.ok(artifacts.some((a) => a.virtualPath === "report.md"));
    assert.ok(artifacts.some((a) => a.virtualPath === "notes.txt"));

    // Verify files were written under custom artifactsDir, not worktreesDir/session-state
    const snap = await sessions.getSession(created.id);
    const sdkId = snap.runs[0]!.sdkSessionId!;
    assert.equal(
      fs.existsSync(path.join(artifactsDir, sdkId, "files", "report.md")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(worktreesDir, "session-state", sdkId, "files", "report.md")),
      false,
    );
  } finally {
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
