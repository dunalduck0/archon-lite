import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AgentToolInputError, AgentToolScopeError } from "./errors.ts";

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;

function isWithinOrEqual(realRoot: string, realCandidate: string): boolean {
  const rel = path.relative(realRoot, realCandidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isStrictlyWithin(realRoot: string, realCandidate: string): boolean {
  const rel = path.relative(realRoot, realCandidate);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function normalizeWorkspaceRelativePath(rawPath: string): string {
  if (typeof rawPath !== "string") {
    throw new AgentToolInputError('Argument "path" must be a non-empty string.');
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new AgentToolInputError('Argument "path" must be a non-empty string.');
  }
  if (trimmed.includes("\0")) {
    throw new AgentToolScopeError("Workspace path must not contain NUL bytes.");
  }
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw new AgentToolScopeError("Workspace path must be relative to the run worktree.");
  }

  const normalized = trimmed.replace(/\\/g, "/");
  const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0) {
    throw new AgentToolInputError("Workspace path must refer to a file inside the worktree.");
  }
  for (const segment of segments) {
    if (segment === "..") {
      throw new AgentToolScopeError("Workspace path must not traverse outside the run worktree.");
    }
  }
  return segments.join("/");
}

async function resolveRealWorktreeRoot(worktreePath: string | undefined): Promise<string> {
  if (typeof worktreePath !== "string" || worktreePath.trim().length === 0) {
    throw new AgentToolScopeError("Run workspace root is not provisioned for this attempt.");
  }
  let lstat: fs.Stats;
  try {
    lstat = await fs.promises.lstat(worktreePath);
  } catch {
    throw new AgentToolScopeError("Run workspace root does not exist.");
  }
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new AgentToolScopeError("Run workspace root must be a real directory.");
  }
  return fs.promises.realpath(worktreePath);
}

async function assertNoEscapingLinksOnPath(
  realRoot: string,
  relPosixPath: string,
  allowMissingLeaf: boolean,
): Promise<{ readonly candidatePath: string; readonly parentDir: string }> {
  const segments = relPosixPath.split("/");
  const candidatePath = path.resolve(realRoot, ...segments);
  if (!isStrictlyWithin(realRoot, candidatePath)) {
    throw new AgentToolScopeError("Workspace path resolves outside the run worktree.");
  }

  let current = realRoot;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const isLeaf = i === segments.length - 1;
    current = path.join(current, seg);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        if (allowMissingLeaf) {
          break;
        }
        throw new AgentToolInputError(`File "${relPosixPath}" does not exist in the workspace.`);
      }
      throw err;
    }

    if (stat.isSymbolicLink()) {
      // Reject any symlink or Windows junction that escapes the worktree, and
      // for write operations reject symlinks/junctions altogether to prevent parent/leaf replacement.
      if (allowMissingLeaf) {
        throw new AgentToolScopeError(
          `Workspace write cannot traverse or overwrite symbolic link "${relPosixPath}".`,
        );
      }
      let realLinkTarget: string;
      try {
        realLinkTarget = await fs.promises.realpath(current);
      } catch {
        throw new AgentToolScopeError("Symbolic link target cannot be resolved safely.");
      }
      if (!isStrictlyWithin(realRoot, realLinkTarget)) {
        throw new AgentToolScopeError(
          `Workspace path "${relPosixPath}" escapes the run worktree via symbolic link.`,
        );
      }
    } else if (!isLeaf && !stat.isDirectory()) {
      throw new AgentToolInputError(
        `Parent path component in "${relPosixPath}" is not a directory.`,
      );
    }
  }

  return {
    candidatePath,
    parentDir: path.dirname(candidatePath),
  };
}

export async function readConfinedWorkspaceFile(
  worktreePath: string | undefined,
  rawRelPath: string,
): Promise<{ readonly path: string; readonly content: string }> {
  const realRoot = await resolveRealWorktreeRoot(worktreePath);
  const relPath = normalizeWorkspaceRelativePath(rawRelPath);
  const { candidatePath } = await assertNoEscapingLinksOnPath(realRoot, relPath, false);

  let realTarget: string;
  try {
    realTarget = await fs.promises.realpath(candidatePath);
  } catch {
    throw new AgentToolInputError(`File "${relPath}" does not exist in the workspace.`);
  }
  if (!isStrictlyWithin(realRoot, realTarget)) {
    throw new AgentToolScopeError(
      `Workspace path "${relPath}" resolves outside the run worktree.`,
    );
  }

  const stat = await fs.promises.stat(realTarget);
  if (!stat.isFile()) {
    throw new AgentToolInputError(`Workspace path "${relPath}" is not a regular file.`);
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new AgentToolInputError(
      `Workspace file "${relPath}" exceeds maximum readable size (${MAX_READ_BYTES} bytes).`,
    );
  }

  const content = await fs.promises.readFile(realTarget, "utf8");
  return { path: relPath, content };
}

export async function writeConfinedWorkspaceFile(
  worktreePath: string | undefined,
  rawRelPath: string,
  content: string,
): Promise<{ readonly path: string; readonly bytesWritten: number }> {
  const realRoot = await resolveRealWorktreeRoot(worktreePath);
  const relPath = normalizeWorkspaceRelativePath(rawRelPath);
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_WRITE_BYTES) {
    throw new AgentToolInputError(
      `Content exceeds maximum writable size (${MAX_WRITE_BYTES} bytes).`,
    );
  }

  const { candidatePath, parentDir } = await assertNoEscapingLinksOnPath(realRoot, relPath, true);

  await fs.promises.mkdir(parentDir, { recursive: true });

  // Re-verify after mkdir that no ancestor became a symlink/junction escaping the worktree.
  await assertNoEscapingLinksOnPath(realRoot, relPath, true);
  const realParent = await fs.promises.realpath(parentDir);
  if (!isWithinOrEqual(realRoot, realParent)) {
    throw new AgentToolScopeError(
      `Parent directory for "${relPath}" resolves outside the run worktree.`,
    );
  }

  // Re-verify target leaf is not a symlink/directory.
  const finalTargetPath = path.join(realParent, path.basename(candidatePath));
  if (!isStrictlyWithin(realRoot, finalTargetPath)) {
    throw new AgentToolScopeError(
      `Target path "${relPath}" resolves outside the run worktree.`,
    );
  }
  try {
    const existingStat = await fs.promises.lstat(finalTargetPath);
    if (existingStat.isSymbolicLink()) {
      throw new AgentToolScopeError(
        `Workspace write refuses to follow symbolic link "${relPath}".`,
      );
    }
    if (existingStat.isDirectory()) {
      throw new AgentToolInputError(
        `Workspace path "${relPath}" is a directory, not a file.`,
      );
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  // Write via temp file inside verified realParent and rename atomically.
  const tmpPath = path.join(realParent, `.archon-tmp-${randomUUID()}`);
  try {
    await fs.promises.writeFile(tmpPath, content, { encoding: "utf8", flag: "wx" });
    // Re-check realParent one last time before rename to guard against concurrent replacement.
    const verifiedParent = await fs.promises.realpath(parentDir);
    if (verifiedParent !== realParent || !isWithinOrEqual(realRoot, verifiedParent)) {
      throw new AgentToolScopeError(
        `Parent directory for "${relPath}" changed outside the run worktree during write.`,
      );
    }
    await fs.promises.rename(tmpPath, finalTargetPath);
  } catch (error) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was already moved or never created.
    }
    throw error;
  }

  return { path: relPath, bytesWritten: bytes };
}

export async function writeConfinedArtifactFile(
  artifactFilesDir: string | undefined,
  rawRelPath: string,
  content: string,
): Promise<{ readonly relativePath: string; readonly bytesWritten: number }> {
  if (typeof artifactFilesDir !== "string" || artifactFilesDir.trim().length === 0) {
    throw new AgentToolScopeError("Run artifact directory is not provisioned for this attempt.");
  }
  const relPath = normalizeWorkspaceRelativePath(rawRelPath);
  if (relPath.split("/").some((segment) => segment === ".git")) {
    throw new AgentToolScopeError('Artifact path must not target ".git" directories.');
  }

  const resolvedFilesDir = path.resolve(artifactFilesDir.trim());
  const sdkSessionDir = path.dirname(resolvedFilesDir);

  try {
    await fs.promises.mkdir(resolvedFilesDir, { recursive: true });
    const sdkSessionLstat = await fs.promises.lstat(sdkSessionDir);
    if (sdkSessionLstat.isSymbolicLink() || !sdkSessionLstat.isDirectory()) {
      throw new AgentToolScopeError("Artifact SDK session root must be a real directory.");
    }
    const filesDirLstat = await fs.promises.lstat(resolvedFilesDir);
    if (filesDirLstat.isSymbolicLink() || !filesDirLstat.isDirectory()) {
      throw new AgentToolScopeError("Artifact files root must be a real directory.");
    }
  } catch (error) {
    if (error instanceof AgentToolScopeError || error instanceof AgentToolInputError) {
      throw error;
    }
    throw new AgentToolScopeError("Failed to prepare confined artifact directory.");
  }

  const written = await writeConfinedWorkspaceFile(resolvedFilesDir, relPath, content);
  return {
    relativePath: written.path,
    bytesWritten: written.bytesWritten,
  };
}
