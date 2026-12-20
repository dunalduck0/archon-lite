// C-09 Store import: the one-time move of v0.2's files into the database (A-17). Reads the
// sessions folder through the file store (same skip rules) and the token hashes in
// access-tokens.json, inserts them in one transaction only while the database has no sessions,
// then renames the folder and the tokens file aside; it never deletes a file. It can go once no
// v0.2 data remains.
import { rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { TOKENS_FILE, createFileStore } from "./file-store.ts";
import type { ImportCounts, PostgresStore } from "./postgres-store.ts";
import { StoreError } from "./store.ts";

export interface ImportOptions {
  /** The data folder holding `sessions/` and `access-tokens.json`. */
  dataDir: string;
  database: Pick<PostgresStore, "importSessions">;
  /** Receives the counts, a skip or a failed rename: names, numbers and codes only. */
  log: (line: string) => void;
  /** Clock for token expiry and the rename stamp (tests). Default Date.now. */
  now?: () => number;
}

export type ImportResult = { imported: ImportCounts; renamed: string[] } | "no-files" | "skipped";

function codeOf(error: unknown): string {
  const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "error";
}

/** UTC time such as 20261220T121426Z, for the renamed files. */
function stampOf(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * Imports `<dataDir>/sessions/` and the tokens file when the folder exists and the database has
 * no sessions. Rejects with a StoreError (the files stay as they were) when they cannot be read
 * or the transaction fails; a rename that fails after the commit only logs.
 */
export async function importFiles({ dataDir, database, log, now = Date.now }: ImportOptions): Promise<ImportResult> {
  const folder = join(dataDir, "sessions");
  try {
    await stat(folder);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "no-files";
    throw new StoreError(codeOf(error));
  }
  const files = createFileStore(folder, { log, now });
  const sessions = await files.loadAll();
  const tokens = await files.loadTokens();
  const imported = await database.importSessions(sessions, tokens);
  if (imported === undefined) {
    log("store import: skipped; the database already has sessions");
    return "skipped";
  }
  log(`store import: ${imported.sessions} sessions, ${imported.messages} messages, ${imported.tokens} tokens`);
  const stamp = stampOf(now());
  const renamed: string[] = [];
  for (const [from, to] of [
    ["sessions", `sessions.imported-${stamp}`],
    [TOKENS_FILE, `access-tokens.imported-${stamp}.json`],
  ] as const) {
    try {
      await rename(join(dataDir, from), join(dataDir, to));
      renamed.push(to);
    } catch (error) {
      if (codeOf(error) === "ENOENT" && from === TOKENS_FILE) continue;
      log(`store import: could not rename ${from} to ${to} (${codeOf(error)}); the rows are imported and will not be imported again`);
    }
  }
  return { imported, renamed };
}
