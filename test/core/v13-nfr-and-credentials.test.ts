import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createIdentityStore } from "../../src/identity/index.ts";
import { measureHostCapacity } from "../../src/sessions/capacity.ts";
import {
  createIsolationGuard,
  IsolationSuspendedError,
} from "../../src/isolation-guard.ts";
import { runBackup, runRestore } from "../../src/backup-restore.ts";
import type { CopilotAdapter } from "../../src/copilot-adapter/index.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

test("v1.3 host-capacity concurrency: measureHostCapacity bounds runs and SessionStore enforces host-wide cap across sessions", async () => {
  const cap = measureHostCapacity({
    cpuCount: 8,
    totalMemoryBytes: 8 * 1024 * 1024 * 1024,
  });
  assert.equal(cap.cpuCount, 8);
  assert.ok(cap.maxConcurrentRuns >= 1 && cap.maxConcurrentRuns <= 8);

  const overridden = measureHostCapacity({
    cpuCount: 8,
    totalMemoryBytes: 8 * 1024 * 1024 * 1024,
    explicitMaxConcurrentRuns: 2,
  });
  assert.equal(overridden.maxConcurrentRuns, 2);

  let active = 0;
  let maxObserved = 0;
  const adapter: CopilotAdapter = {
    mode: "live",
    async runPrompt(_input, callbacks) {
      active += 1;
      maxObserved = Math.max(maxObserved, active);
      await new Promise((r) => setTimeout(r, 60));
      callbacks.onDelta("done");
      active -= 1;
    },
    async retireUserClient() {},
    async dispose() {},
  };

  const store = createTestSessionStore({
    adapter,
    maxConcurrentRuns: 1,
  });
  await store.recover();

  const alice = { githubId: "1001", login: "alice", avatarUrl: "" };
  const s1 = await store.createSession(alice, { title: "Session 1" });
  const s2 = await store.createSession(alice, { title: "Session 2" });

  const r1 = await store.submitPrompt(s1.id, alice, "first");
  const r2 = await store.submitPrompt(s2.id, alice, "second");

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const a = (await store.getSession(s1.id)).runs.find((r) => r.id === r1.run.id);
    const b = (await store.getSession(s2.id)).runs.find((r) => r.id === r2.run.id);
    if (a?.status === "finished" && b?.status === "finished") {
      break;
    }
    await new Promise((r) => setTimeout(r, 20));
  }

  const finalA = (await store.getSession(s1.id)).runs.find((r) => r.id === r1.run.id);
  const finalB = (await store.getSession(s2.id)).runs.find((r) => r.id === r2.run.id);
  assert.equal(finalA?.status, "finished");
  assert.equal(finalB?.status, "finished");
  assert.equal(maxObserved, 1, "host-wide concurrency cap must prevent >1 active run across sessions");

  await store.dispose();
});

test("v1.3 isolation guard: suspends admissions and writes on failure and verifies startup isolation", async () => {
  const guard = createIsolationGuard();
  assert.equal(guard.isSuspended(), false);
  assert.doesNotThrow(() => guard.assertWritable());
  assert.doesNotThrow(() => guard.assertAdmissionsAllowed());

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "archon-iso-"));
  try {
    const okResult = await guard.verifyStartupIsolation({
      copilotHomesDir: path.join(tmpDir, "homes"),
      worktreesDir: path.join(tmpDir, "worktrees"),
      devContainerRunnerKind: "docker",
      requireDockerRunner: true,
    });
    assert.equal(okResult.ok, true);
    assert.equal(guard.isSuspended(), false);

    const failGuard = createIsolationGuard();
    const failResult = await failGuard.verifyStartupIsolation({
      copilotHomesDir: path.join(tmpDir, "homes"),
      worktreesDir: path.join(tmpDir, "worktrees"),
      devContainerRunnerKind: "standin",
      requireDockerRunner: true,
    });
    assert.equal(failResult.ok, false);
    assert.equal(failGuard.isSuspended(), true);
    assert.match(failGuard.suspensionReason() ?? "", /Docker dev container runner/);
    assert.throws(() => failGuard.assertWritable(), IsolationSuspendedError);
    assert.throws(() => failGuard.assertAdmissionsAllowed(), IsolationSuspendedError);

    // Runtime isolation check: removing worktreesDir at runtime trips fail-closed suspension
    rmSync(path.join(tmpDir, "worktrees"), { recursive: true, force: true });
    const runtimeFail = await guard.verifyRuntimeIsolation();
    assert.equal(runtimeFail.ok, false);
    assert.equal(guard.isSuspended(), true);
    assert.throws(() => guard.assertWritable(), IsolationSuspendedError);
    assert.throws(() => guard.assertAdmissionsAllowed(), IsolationSuspendedError);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v1.3 backup/restore: creates checksummed backup, rejects tampered restore, restores state and runs reconciliation", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "archon-backup-"));
  try {
    const worktreesDir = path.join(root, "worktrees");
    const keysDir = path.join(root, "keys");
    const backupDir = path.join(root, "backup-out");
    const restoreWorktrees = path.join(root, "restored-worktrees");
    const restoreKeys = path.join(root, "restored-keys");

    mkdirSync(path.join(worktreesDir, "run-1"), { recursive: true });
    writeFileSync(path.join(worktreesDir, "run-1", "notes.txt"), "worktree-edit-persisted\n", "utf8");
    mkdirSync(keysDir, { recursive: true });
    writeFileSync(path.join(keysDir, "cookie.key"), "test-deployment-key-material\n", "utf8");

    const dbSql = "-- fake pg_dump\nINSERT INTO sessions VALUES ('s1');\n";
    let dumpedCmd = "";
    const manifest = await runBackup({
      backupDir,
      databaseUrl: "postgres://postgres:postgres@127.0.0.1:4332/archon",
      worktreesDir,
      keysDir,
      execCommand: async (file, args) => {
        dumpedCmd = `${file} ${args.join(" ")}`;
        return { stdout: dbSql, stderr: "" };
      },
    });

    assert.match(dumpedCmd, /pg_dump/);
    assert.equal(manifest.version, 1);
    assert.equal(manifest.databaseIncluded, true);
    assert.equal(manifest.worktreesIncluded, true);
    assert.equal(manifest.keysIncluded, true);
    assert.ok(manifest.artifacts.length >= 3);

    let restoredCmd = "";
    let reconciled = false;
    const restored = await runRestore({
      backupDir,
      databaseUrl: "postgres://postgres:postgres@127.0.0.1:4332/archon",
      worktreesDir: restoreWorktrees,
      keysDir: restoreKeys,
      execCommand: async (file, args) => {
        restoredCmd = `${file} ${args.join(" ")}`;
        return { stdout: "", stderr: "" };
      },
      reconcileAfterRestore: async () => {
        reconciled = true;
      },
    });

    assert.match(restoredCmd, /psql/);
    assert.equal(reconciled, true);
    assert.equal(restored.reconciledBeforeWrites, true);
    assert.equal(
      readFileSync(path.join(restoreWorktrees, "run-1", "notes.txt"), "utf8"),
      "worktree-edit-persisted\n",
    );
    assert.equal(
      readFileSync(path.join(restoreKeys, "cookie.key"), "utf8"),
      "test-deployment-key-material\n",
    );

    // Tampering with database.sql must fail checksum verification before any restore runs.
    writeFileSync(path.join(backupDir, "database.sql"), "-- tampered!\n", "utf8");
    let restoreAttempted = false;
    await assert.rejects(
      () =>
        runRestore({
          backupDir,
          databaseUrl: "postgres://postgres:postgres@127.0.0.1:4332/archon",
          worktreesDir: restoreWorktrees,
          keysDir: restoreKeys,
          execCommand: async () => {
            restoreAttempted = true;
            return { stdout: "", stderr: "" };
          },
          reconcileAfterRestore: async () => undefined,
        }),
      /checksum mismatch/i,
    );
    assert.equal(restoreAttempted, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.3 independent credentials: separate GitHub vs Copilot grants, entitlement denial, and independent revocation", async () => {
  let nowMs = Date.parse("2026-04-01T12:00:00.000Z");
  let copilotAllowed = true;
  let nextToken = "ghu_tok_1";

  const mockFetch: typeof globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://github.com/login/device/code") {
      return new Response(
        JSON.stringify({
          device_code: `dc-${Math.random()}`,
          user_code: "TEST-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === "https://github.com/login/oauth/access_token") {
      return new Response(JSON.stringify({ access_token: nextToken }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === "https://api.github.com/user") {
      return new Response(
        JSON.stringify({ id: 1001, login: "alice", avatar_url: "" }),
        { status: 200, headers: { "Content-Type": "application/json", "X-OAuth-Scopes": "repo" } },
      );
    }
    if (url === "https://api.github.com/copilot_internal/v2/token") {
      return new Response(JSON.stringify({}), {
        status: copilotAllowed ? 200 : 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const store = createIdentityStore({
    authMode: "device",
    githubClientId: "Iv1.test",
    backend: createMemoryIdentityBackend(() => nowMs),
    cookieSecret: "test-secret",
    admittedGithubIds: ["1001"],
    ownerGithubId: "1001",
    fetch: mockFetch,
    now: () => nowMs,
  });
  await store.migrate();

  // 1. GitHub-only grant stores githubToken and leaves copilotToken null.
  nextToken = "ghu_github_only";
  const fGh = await store.startDeviceFlow("b1", "github");
  const rGh = await store.pollDeviceFlow(fGh.flowId, "b1");
  assert.equal(rGh.status, "authorized");
  assert.equal(await store.getCredential("1001", "githubToken"), "ghu_github_only");
  assert.equal(await store.getCredential("1001", "copilotToken"), null);

  // 2. Copilot-only grant stores distinct copilotToken without overwriting githubToken.
  nextToken = "ghu_copilot_only";
  const fCp = await store.startDeviceFlow("b1", "copilot");
  const rCp = await store.pollDeviceFlow(fCp.flowId, "b1");
  assert.equal(rCp.status, "authorized");
  assert.equal(await store.getCredential("1001", "githubToken"), "ghu_github_only");
  assert.equal(await store.getCredential("1001", "copilotToken"), "ghu_copilot_only");

  // 3. Revoking copilotToken leaves githubToken intact.
  await store.revokeCredential("1001", "copilotToken");
  assert.equal(await store.getCredential("1001", "copilotToken"), null);
  assert.equal(await store.getCredential("1001", "githubToken"), "ghu_github_only");

  // 4. Denied Copilot entitlement during "all" grant stores githubToken only.
  copilotAllowed = false;
  nextToken = "ghu_no_copilot";
  const fAll = await store.startDeviceFlow("b1", "all");
  const rAll = await store.pollDeviceFlow(fAll.flowId, "b1");
  assert.equal(rAll.status, "authorized");
  assert.equal(await store.getCredential("1001", "githubToken"), "ghu_no_copilot");
  assert.equal(await store.getCredential("1001", "copilotToken"), null);

  await store.dispose();
});
