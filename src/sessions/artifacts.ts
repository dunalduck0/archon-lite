import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type {
  ArtifactViewKind,
  ResolvedSessionArtifact,
  SessionArtifactEntry,
} from "./types.ts";

export interface ArtifactRunSource {
  readonly id: string;
  readonly sdkSessionId?: string;
  readonly authorId: string;
  readonly authorLogin: string;
}

export interface MappedArtifact {
  readonly entry: SessionArtifactEntry;
  readonly diskPath: string;
  readonly filesRootReal: string;
}

const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
]);

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const HTML_EXTENSIONS = new Set([".html", ".htm"]);

const NON_TEXT_EXTENSIONS = new Set([
  ".bin",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".o",
  ".obj",
  ".class",
  ".jar",
  ".pyc",
  ".mp3",
  ".mp4",
  ".mov",
  ".avi",
  ".wav",
  ".ogg",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".ico",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".sqlite",
  ".db",
]);

const TEXT_CODE_EXTENSIONS = new Set([
  ".txt",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".scss",
  ".less",
  ".xml",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".bat",
  ".cmd",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cc",
  ".cs",
  ".php",
  ".sql",
  ".graphql",
  ".gql",
  ".log",
  ".csv",
  ".tsv",
  ".diff",
  ".patch",
  ".dockerfile",
  ".gitignore",
  ".editorconfig",
  ".npmrc",
]);

const TEXT_BASENAMES = new Set(["makefile", "dockerfile", "readme", "license"]);

export interface ArtifactResolutionOptions {
  readonly artifactsDir?: string;
  readonly copilotHomesDir?: string;
  readonly worktreesDir?: string;
}

export function resolveCopilotHomesDir(options: {
  readonly copilotHomesDir?: string;
  readonly worktreesDir?: string;
}): string | undefined {
  if (options.copilotHomesDir !== undefined && options.copilotHomesDir.trim().length > 0) {
    return path.resolve(options.copilotHomesDir.trim());
  }
  if (options.worktreesDir !== undefined && options.worktreesDir.trim().length > 0) {
    return path.join(path.resolve(options.worktreesDir.trim()), "copilot-homes");
  }
  return undefined;
}

export function resolveArtifactsRoot(options: {
  readonly artifactsDir?: string;
  readonly worktreesDir?: string;
}): string | undefined {
  if (options.artifactsDir !== undefined && options.artifactsDir.trim().length > 0) {
    return path.resolve(options.artifactsDir.trim());
  }
  if (options.worktreesDir !== undefined && options.worktreesDir.trim().length > 0) {
    return path.join(path.resolve(options.worktreesDir.trim()), "session-state");
  }
  return undefined;
}

export function resolveRunSessionStateRoot(
  authorId: string,
  options: ArtifactResolutionOptions,
): string | undefined {
  if (options.artifactsDir !== undefined && options.artifactsDir.trim().length > 0) {
    return path.resolve(options.artifactsDir.trim());
  }
  const trimmedAuthor = authorId.trim();
  if (!isSafeSdkSessionId(trimmedAuthor)) {
    return undefined;
  }
  const copilotHomesDir = resolveCopilotHomesDir(options);
  if (copilotHomesDir === undefined) {
    return undefined;
  }
  return path.join(copilotHomesDir, trimmedAuthor, "session-state");
}

export function resolveRunArtifactFilesDir(
  run: Pick<ArtifactRunSource, "authorId" | "sdkSessionId">,
  options: ArtifactResolutionOptions,
): { readonly rootDir: string; readonly filesDir: string } | null {
  const sdkSessionId = run.sdkSessionId?.trim();
  if (sdkSessionId === undefined || !isSafeSdkSessionId(sdkSessionId)) {
    return null;
  }
  const rootDir = resolveRunSessionStateRoot(run.authorId, options);
  if (rootDir === undefined) {
    return null;
  }
  return {
    rootDir,
    filesDir: path.join(rootDir, sdkSessionId, "files"),
  };
}

export function isSafeSdkSessionId(sdkSessionId: string): boolean {
  const trimmed = sdkSessionId.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes(":") ||
    trimmed.includes("..")
  ) {
    return false;
  }
  return true;
}

export function validateVirtualArtifactPath(rawPath: string): string | null {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    return null;
  }
  if (
    rawPath.includes("\0") ||
    rawPath.includes("\\") ||
    rawPath.startsWith("/") ||
    rawPath.endsWith("/") ||
    rawPath.includes("//")
  ) {
    return null;
  }
  if (/%2e|%2f|%5c|%00/i.test(rawPath)) {
    return null;
  }
  const segments = rawPath.split("/");
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment === ".git" ||
      segment.includes("\0")
    ) {
      return null;
    }
  }
  return segments.join("/");
}

function isInsideRealRoot(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) {
    return true;
  }
  const prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  if (process.platform === "win32") {
    return candidateReal.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return candidateReal.startsWith(prefix);
}

function looksBinarySample(sample: Buffer): boolean {
  const len = Math.min(sample.length, 512);
  if (len === 0) {
    return false;
  }
  let suspicious = 0;
  for (let i = 0; i < len; i += 1) {
    const byte = sample[i]!;
    if (byte === 0) {
      return true;
    }
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) {
      suspicious += 1;
    }
  }
  return suspicious / len > 0.2;
}

export function classifyArtifactFile(
  fileName: string,
  diskPath?: string,
): { kind: ArtifactViewKind; viewable: boolean; contentType: string } {
  const lowerName = fileName.toLowerCase();
  const ext = path.extname(lowerName);

  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return { kind: "markdown", viewable: true, contentType: "text/markdown; charset=utf-8" };
  }
  if (HTML_EXTENSIONS.has(ext)) {
    return { kind: "html", viewable: true, contentType: "text/html; charset=utf-8" };
  }
  const imageMime = IMAGE_TYPES.get(ext);
  if (imageMime !== undefined) {
    return { kind: "image", viewable: true, contentType: imageMime };
  }
  if (NON_TEXT_EXTENSIONS.has(ext)) {
    return { kind: "other", viewable: false, contentType: "application/octet-stream" };
  }
  if (TEXT_CODE_EXTENSIONS.has(ext) || TEXT_BASENAMES.has(lowerName)) {
    return { kind: "code", viewable: true, contentType: "text/plain; charset=utf-8" };
  }

  // Unknown extension: sniff initial bytes for binary content.
  if (diskPath !== undefined) {
    try {
      const fd = fs.openSync(diskPath, "r");
      try {
        const buf = Buffer.alloc(512);
        const bytesRead = fs.readSync(fd, buf, 0, 512, 0);
        if (looksBinarySample(buf.subarray(0, bytesRead))) {
          return { kind: "other", viewable: false, contentType: "application/octet-stream" };
        }
        return { kind: "code", viewable: true, contentType: "text/plain; charset=utf-8" };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return { kind: "other", viewable: false, contentType: "application/octet-stream" };
    }
  }

  return { kind: "other", viewable: false, contentType: "application/octet-stream" };
}

function assignDeterministicVirtualPath(
  originalRelPath: string,
  taken: ReadonlySet<string>,
): string {
  if (!taken.has(originalRelPath)) {
    return originalRelPath;
  }
  const slashIdx = originalRelPath.lastIndexOf("/");
  const dirPart = slashIdx >= 0 ? originalRelPath.slice(0, slashIdx + 1) : "";
  const baseName = slashIdx >= 0 ? originalRelPath.slice(slashIdx + 1) : originalRelPath;
  const dotIdx = baseName.lastIndexOf(".");
  const hasExt = dotIdx > 0;
  const stem = hasExt ? baseName.slice(0, dotIdx) : baseName;
  const ext = hasExt ? baseName.slice(dotIdx) : "";

  let counter = 2;
  while (true) {
    const candidate = `${dirPart}${stem}-${counter}${ext}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
    counter += 1;
  }
}

// C3 metadata lives outside SDK files/ trees, so it is neither an artifact nor
// agent-writable through workspace.writeArtifact. Keep tombstones: a removed
// file's URL must not silently start serving another participant's content.
function loadArtifactNames(
  runs: readonly ArtifactRunSource[],
  options: ArtifactResolutionOptions,
): { names: Map<string, string>; save: () => void } | undefined {
  const first = runs[0];
  const root = options.artifactsDir?.trim() || resolveCopilotHomesDir(options);
  if (first === undefined || root === undefined || root.length === 0) return undefined;
  const rootReal = fs.realpathSync(root);
  const metadataDir = path.join(rootReal, ".archon-artifact-names");
  fs.mkdirSync(metadataDir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(metadataDir).isSymbolicLink() ||
      !isInsideRealRoot(rootReal, fs.realpathSync(metadataDir))) {
    throw new Error("Artifact name metadata directory must remain inside its configured root.");
  }
  const key = createHash("sha256").update(JSON.stringify([first.authorId, first.id])).digest("hex");
  const file = path.join(metadataDir, `${key}.json`);
  const names = new Map<string, string>();
  const taken = new Set<string>();
  let original = "";
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error("Artifact name metadata must be a regular file.");
    }
    original = fs.readFileSync(file, "utf8");
    const records: unknown = JSON.parse(original);
    if (!Array.isArray(records)) throw new Error("Invalid artifact name metadata.");
    for (const record of records) {
      if (!Array.isArray(record) || record.length !== 2 ||
          typeof record[0] !== "string" || typeof record[1] !== "string" ||
          validateVirtualArtifactPath(record[1]) === null ||
          names.has(record[0]) || taken.has(record[1])) {
        throw new Error("Invalid artifact name metadata.");
      }
      names.set(record[0], record[1]);
      taken.add(record[1]);
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  return {
    names,
    save() {
      const content = JSON.stringify([...names]);
      if (content === original) return;
      const temporary = path.join(metadataDir, `${key}.${randomUUID()}.tmp`);
      try {
        fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    },
  };
}

export function buildSessionArtifactMap(
  runs: readonly ArtifactRunSource[],
  artifactsOptions: string | ArtifactResolutionOptions | undefined,
): Map<string, MappedArtifact> {
  const virtualMap = new Map<string, MappedArtifact>();
  if (artifactsOptions === undefined) {
    return virtualMap;
  }

  const resolvedOptions: ArtifactResolutionOptions =
    typeof artifactsOptions === "string"
      ? { artifactsDir: artifactsOptions }
      : artifactsOptions;

  // An absent artifact root is normal before the first SDK session writes.
  const metadataRoot = resolvedOptions.artifactsDir?.trim() || resolveCopilotHomesDir(resolvedOptions);
  const allocation = metadataRoot !== undefined && fs.existsSync(metadataRoot)
    ? loadArtifactNames(runs, resolvedOptions)
    : undefined;
  const allocatedNames = allocation?.names ?? new Map<string, string>();
  const taken = new Set(allocatedNames.values());
  const seenRunKeys = new Set<string>();

  for (const run of runs) {
    const resolved = resolveRunArtifactFilesDir(run, resolvedOptions);
    if (resolved === null) {
      continue;
    }
    const sdkSessionId = run.sdkSessionId!.trim();
    const runKey = `${resolved.rootDir}::${sdkSessionId}`;
    if (seenRunKeys.has(runKey)) {
      continue;
    }
    seenRunKeys.add(runKey);

    let rootReal: string;
    try {
      rootReal = fs.realpathSync(resolved.rootDir);
    } catch {
      continue;
    }

    const filesDir = path.join(rootReal, sdkSessionId, "files");
    let filesDirLstat: fs.Stats;
    try {
      filesDirLstat = fs.lstatSync(filesDir);
    } catch {
      continue;
    }
    if (filesDirLstat.isSymbolicLink() || !filesDirLstat.isDirectory()) {
      continue;
    }

    let filesRootReal: string;
    try {
      filesRootReal = fs.realpathSync(filesDir);
    } catch {
      continue;
    }
    if (!isInsideRealRoot(rootReal, filesRootReal)) {
      continue;
    }

    const visitedDirs = new Set<string>([filesRootReal]);

    const walk = (currentDir: string, relPrefix: string): void => {
      let names: string[];
      try {
        names = fs.readdirSync(currentDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      } catch {
        return;
      }

      for (const name of names) {
        if (name === "." || name === ".." || name === ".git" || name.includes("\0")) {
          continue;
        }
        const fullPath = path.join(currentDir, name);
        let entryLstat: fs.Stats;
        try {
          entryLstat = fs.lstatSync(fullPath);
        } catch {
          continue;
        }

        let targetReal: string;
        let targetStat: fs.Stats;
        try {
          targetReal = fs.realpathSync(fullPath);
          targetStat = fs.statSync(targetReal);
        } catch {
          // Broken symlink/junction or unreadable target — skip safely.
          continue;
        }

        // Strict containment: reject any symlink or Windows junction escaping filesRootReal.
        if (!isInsideRealRoot(filesRootReal, targetReal)) {
          continue;
        }
        if (entryLstat.isSymbolicLink() && targetReal === filesRootReal) {
          continue;
        }

        const relPosix = relPrefix.length > 0 ? `${relPrefix}/${name}` : name;
        if (targetStat.isDirectory()) {
          if (visitedDirs.has(targetReal)) {
            continue;
          }
          visitedDirs.add(targetReal);
          walk(targetReal, relPosix);
          continue;
        }

        if (!targetStat.isFile()) {
          continue;
        }

        const safeRel = validateVirtualArtifactPath(relPosix);
        if (safeRel === null) {
          continue;
        }

        const source = JSON.stringify([run.authorId, sdkSessionId, safeRel]);
        const virtualPath = allocatedNames.get(source) ?? assignDeterministicVirtualPath(safeRel, taken);
        allocatedNames.set(source, virtualPath);
        taken.add(virtualPath);
        const virtualName = virtualPath.includes("/")
          ? virtualPath.slice(virtualPath.lastIndexOf("/") + 1)
          : virtualPath;
        const classification = classifyArtifactFile(virtualName, targetReal);

        virtualMap.set(virtualPath, {
          entry: {
            virtualPath,
            originalPath: safeRel,
            name: virtualName,
            kind: classification.kind,
            viewable: classification.viewable,
            contentType: classification.contentType,
            size: targetStat.size,
            runId: run.id,
            sdkSessionId,
            authorId: run.authorId,
            authorLogin: run.authorLogin,
            modifiedAt: targetStat.mtime.toISOString(),
          },
          diskPath: targetReal,
          filesRootReal,
        });
      }
    };

    walk(filesRootReal, "");
  }

  allocation?.save();
  return virtualMap;
}

export function readMappedArtifactUnredacted(
  mapped: MappedArtifact,
): ResolvedSessionArtifact | null {
  if (!mapped.entry.viewable) {
    return null;
  }

  let realPath: string;
  let stat: fs.Stats;
  try {
    realPath = fs.realpathSync(mapped.diskPath);
    stat = fs.statSync(realPath);
  } catch {
    return null;
  }

  if (!isInsideRealRoot(mapped.filesRootReal, realPath) || !stat.isFile()) {
    return null;
  }

  try {
    const content = fs.readFileSync(realPath);
    if (mapped.entry.kind === "image") {
      return {
        entry: mapped.entry,
        content,
      };
    }
    return {
      entry: mapped.entry,
      content,
      text: content.toString("utf8"),
    };
  } catch {
    return null;
  }
}
