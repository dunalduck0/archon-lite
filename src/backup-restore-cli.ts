import path from "node:path";
import { pathToFileURL } from "node:url";
import { runBackup, runRestore, type BackupManifest, type RestoreResult } from "./backup-restore.ts";
import { createCopilotAdapter } from "./copilot-adapter/index.ts";
import { createGitHubAdapter, resolveGitHubConfigFromEnv } from "./github/index.ts";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "./identity/index.ts";
import { createMemoryStore } from "./memory/index.ts";
import { createSessionStore } from "./sessions/index.ts";

export interface ReconciledRestoreOutput extends RestoreResult {
  readonly reconciledSessionCount: number;
  readonly reconciledPullRequestCount: number;
}

function parseFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

export async function runBackupRestoreCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<BackupManifest | ReconciledRestoreOutput> {
  const command = argv[0];
  if (command !== "backup" && command !== "restore") {
    throw new Error(
      "Usage: node src/backup-restore-cli.ts <backup|restore> --backup-dir <dir> [--pg-container <name>] [--pg-db <name>] [--pg-user <user>] [--worktrees-dir <dir>] [--keys-dir <dir>] [--database-url <url>]",
    );
  }

  const backupDir = parseFlag(argv, "--backup-dir");
  if (!backupDir || backupDir.trim().length === 0) {
    throw new Error("--backup-dir is required.");
  }

  const pgContainer = parseFlag(argv, "--pg-container");
  const pgDb = parseFlag(argv, "--pg-db");
  const pgUser = parseFlag(argv, "--pg-user");
  const worktreesDir = parseFlag(argv, "--worktrees-dir") ?? env.ARCHON_WORKTREES_DIR;
  const keysDir = parseFlag(argv, "--keys-dir");
  const databaseUrl = parseFlag(argv, "--database-url") ?? env.DATABASE_URL;

  if (command === "backup") {
    const manifest = await runBackup({
      backupDir,
      ...(pgContainer ? { pgDumpContainer: pgContainer } : {}),
      ...(pgDb ? { pgDatabaseName: pgDb } : {}),
      ...(pgUser ? { pgUser } : {}),
      ...(databaseUrl && !pgContainer ? { databaseUrl } : {}),
      ...(worktreesDir ? { worktreesDir } : {}),
      ...(keysDir ? { keysDir } : {}),
    });
    return manifest;
  }

  const restoreDatabaseUrl =
    databaseUrl && databaseUrl.trim().length > 0
      ? databaseUrl.trim()
      : pgDb && env.DATABASE_URL
        ? env.DATABASE_URL.replace(/\/[^/?]+(\?.*)?$/, `/${pgDb}$1`)
        : undefined;

  let reconciledSessionCount = 0;
  let reconciledPullRequestCount = 0;

  const result = await runRestore({
    backupDir,
    ...(pgContainer ? { pgRestoreContainer: pgContainer } : {}),
    ...(pgDb ? { pgDatabaseName: pgDb } : {}),
    ...(pgUser ? { pgUser } : {}),
    ...(databaseUrl && !pgContainer ? { databaseUrl } : {}),
    ...(worktreesDir ? { worktreesDir } : {}),
    ...(keysDir ? { keysDir } : {}),
    reconcileAfterRestore: async () => {
      if (!restoreDatabaseUrl) {
        return;
      }
      const restoreEnv: NodeJS.ProcessEnv = {
        ...env,
        DATABASE_URL: restoreDatabaseUrl,
      };
      const resolvedWorktrees = worktreesDir ? path.resolve(worktreesDir) : path.resolve(backupDir, "worktrees");
      const copilotHomesDir =
        env.ARCHON_COPILOT_HOMES_DIR && env.ARCHON_COPILOT_HOMES_DIR.trim().length > 0
          ? path.resolve(env.ARCHON_COPILOT_HOMES_DIR.trim())
          : path.join(resolvedWorktrees, "copilot-homes");

      const identity = createIdentityStore(resolveIdentityConfigFromEnv(restoreEnv));
      const github = createGitHubAdapter(resolveGitHubConfigFromEnv(restoreEnv));
      const adapter = createCopilotAdapter({ mode: "live", copilotHomesDir });
      const memory = createMemoryStore({ databaseUrl: restoreDatabaseUrl });
      const sessions = createSessionStore({
        adapter,
        identity,
        github,
        worktreesDir: resolvedWorktrees,
        copilotHomesDir,
        databaseUrl: restoreDatabaseUrl,
      });

      try {
        await identity.migrate();
        await github.migrate();
        await memory.migrate();
        await sessions.migrate();
        await sessions.recover();
        const restoredSessions = await sessions.listSessions();
        reconciledSessionCount = restoredSessions.length;
        for (const s of restoredSessions) {
          const snap = await sessions.getSession(s.id);
          reconciledPullRequestCount += (snap.pullRequests ?? []).length;
        }
      } finally {
        await sessions.dispose();
        await adapter.dispose();
        await memory.dispose();
        await identity.dispose();
      }
    },
  });

  return {
    ...result,
    reconciledSessionCount,
    reconciledPullRequestCount,
  };
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runBackupRestoreCli(process.argv.slice(2))
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
