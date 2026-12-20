import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface BackupArtifactEntry {
  readonly relativePath: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface BackupManifest {
  readonly version: 1;
  readonly createdAt: string;
  readonly databaseIncluded: boolean;
  readonly worktreesIncluded: boolean;
  readonly keysIncluded: boolean;
  readonly artifacts: readonly BackupArtifactEntry[];
}

export interface RunBackupOptions {
  readonly backupDir: string;
  readonly databaseUrl?: string;
  readonly pgDumpContainer?: string;
  readonly pgDatabaseName?: string;
  readonly pgUser?: string;
  readonly worktreesDir?: string;
  readonly keysDir?: string;
  readonly execCommand?: (
    file: string,
    args: readonly string[],
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface RunRestoreOptions {
  readonly backupDir: string;
  readonly databaseUrl?: string;
  readonly pgRestoreContainer?: string;
  readonly pgDatabaseName?: string;
  readonly pgUser?: string;
  readonly worktreesDir?: string;
  readonly keysDir?: string;
  readonly reconcileAfterRestore?: () => Promise<void>;
  readonly execCommand?: (
    file: string,
    args: readonly string[],
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface RestoreResult {
  readonly manifest: BackupManifest;
  readonly verifiedFiles: number;
  readonly databaseRestored: boolean;
  readonly worktreesRestored: boolean;
  readonly keysRestored: boolean;
  readonly reconciledBeforeWrites: boolean;
}

async function sha256File(filePath: string): Promise<{ bytes: number; sha256: string }> {
  const buf = await fs.promises.readFile(filePath);
  return {
    bytes: buf.byteLength,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

async function copyDirectoryRecursive(src: string, dest: string): Promise<void> {
  await fs.promises.mkdir(dest, { recursive: true });
  const entries = await fs.promises.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.promises.copyFile(srcPath, destPath);
    }
  }
}

async function collectFileEntries(
  rootDir: string,
  subDir: string,
): Promise<BackupArtifactEntry[]> {
  const results: BackupArtifactEntry[] = [];
  const full = path.join(rootDir, subDir);
  if (!fs.existsSync(full)) {
    return results;
  }
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        await walk(p);
      } else if (entry.isFile()) {
        const stat = await sha256File(p);
        results.push({
          relativePath: path.relative(rootDir, p).split(path.sep).join("/"),
          bytes: stat.bytes,
          sha256: stat.sha256,
        });
      }
    }
  };
  await walk(full);
  return results;
}

async function defaultExec(
  file: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(file, [...args], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return { stdout: String(res.stdout), stderr: String(res.stderr) };
}

export async function runBackup(options: RunBackupOptions): Promise<BackupManifest> {
  const execFn = options.execCommand ?? defaultExec;
  const backupDir = path.resolve(options.backupDir);
  await fs.promises.mkdir(backupDir, { recursive: true, mode: 0o700 });

  const artifacts: BackupArtifactEntry[] = [];
  let databaseIncluded = false;
  let worktreesIncluded = false;
  let keysIncluded = false;

  if (options.pgDumpContainer || options.databaseUrl) {
    const sqlPath = path.join(backupDir, "database.sql");
    if (options.pgDumpContainer) {
      const dbUser = options.pgUser ?? "archon";
      const dbName = options.pgDatabaseName ?? "archon_live";
      const { stdout } = await execFn("docker", [
        "exec",
        options.pgDumpContainer,
        "pg_dump",
        "-U",
        dbUser,
        "--clean",
        "--if-exists",
        dbName,
      ]);
      await fs.promises.writeFile(sqlPath, stdout, { encoding: "utf8", mode: 0o600 });
    } else if (options.databaseUrl) {
      const { stdout } = await execFn("pg_dump", ["--clean", "--if-exists", options.databaseUrl]);
      await fs.promises.writeFile(sqlPath, stdout, { encoding: "utf8", mode: 0o600 });
    }
    const stat = await sha256File(sqlPath);
    artifacts.push({ relativePath: "database.sql", bytes: stat.bytes, sha256: stat.sha256 });
    databaseIncluded = true;
  }

  if (options.worktreesDir && fs.existsSync(options.worktreesDir)) {
    const dest = path.join(backupDir, "worktrees");
    await copyDirectoryRecursive(options.worktreesDir, dest);
    artifacts.push(...(await collectFileEntries(backupDir, "worktrees")));
    worktreesIncluded = true;
  }

  if (options.keysDir && fs.existsSync(options.keysDir)) {
    const dest = path.join(backupDir, "keys");
    await copyDirectoryRecursive(options.keysDir, dest);
    artifacts.push(...(await collectFileEntries(backupDir, "keys")));
    keysIncluded = true;
  }

  const manifest: BackupManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    databaseIncluded,
    worktreesIncluded,
    keysIncluded,
    artifacts,
  };
  await fs.promises.writeFile(
    path.join(backupDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
  return manifest;
}

export async function runRestore(options: RunRestoreOptions): Promise<RestoreResult> {
  const execFn = options.execCommand ?? defaultExec;
  const backupDir = path.resolve(options.backupDir);
  const manifestRaw = await fs.promises.readFile(path.join(backupDir, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestRaw) as BackupManifest;

  if (manifest.version !== 1 || !Array.isArray(manifest.artifacts)) {
    throw new Error("Unsupported or corrupt backup manifest.");
  }

  for (const entry of manifest.artifacts) {
    const targetPath = path.resolve(backupDir, entry.relativePath);
    const rel = path.relative(backupDir, targetPath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Unsafe backup artifact path: ${entry.relativePath}`);
    }
    const actual = await sha256File(targetPath);
    if (actual.sha256 !== entry.sha256 || actual.bytes !== entry.bytes) {
      throw new Error(`Backup checksum mismatch for ${entry.relativePath}.`);
    }
  }

  let databaseRestored = false;
  let worktreesRestored = false;
  let keysRestored = false;

  if (manifest.databaseIncluded && (options.pgRestoreContainer || options.databaseUrl)) {
    const sqlPath = path.join(backupDir, "database.sql");
    if (options.pgRestoreContainer) {
      const dbUser = options.pgUser ?? "archon";
      const dbName = options.pgDatabaseName ?? "archon_live";
      await execFn("sh", [
        "-c",
        `docker exec -i ${options.pgRestoreContainer} psql -v ON_ERROR_STOP=1 -U ${dbUser} -d ${dbName} < ${JSON.stringify(sqlPath)}`,
      ]);
    } else if (options.databaseUrl) {
      await execFn("psql", ["-v", "ON_ERROR_STOP=1", options.databaseUrl, "-f", sqlPath]);
    }
    databaseRestored = true;
  }

  if (manifest.worktreesIncluded && options.worktreesDir) {
    const src = path.join(backupDir, "worktrees");
    await copyDirectoryRecursive(src, options.worktreesDir);
    worktreesRestored = true;
  }

  if (manifest.keysIncluded && options.keysDir) {
    const src = path.join(backupDir, "keys");
    await copyDirectoryRecursive(src, options.keysDir);
    keysRestored = true;
  }

  let reconciledBeforeWrites = false;
  if (options.reconcileAfterRestore) {
    await options.reconcileAfterRestore();
    reconciledBeforeWrites = true;
  }

  return {
    manifest,
    verifiedFiles: manifest.artifacts.length,
    databaseRestored,
    worktreesRestored,
    keysRestored,
    reconciledBeforeWrites,
  };
}
