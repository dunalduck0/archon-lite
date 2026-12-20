// C-09 Store import: the one-time move of v0.2's session files into the database (A-17). Reads
// the sessions folder through the file store (same skip rules; authorless files become the
// owner's), inserts them in one transaction only while the database has no sessions, then
// renames the folder aside; it never deletes a file. v0.2's access-tokens.json is no longer
// imported and stays where it is. It can go once no v0.2 data remains.
import { rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { createFileStore } from "./file-store.ts";
import type { ImportCounts, PostgresStore } from "./postgres-store.ts";
import { StoreError } from "./store.ts";

export interface ImportOptions {
  /** The data folder holding `sessions/`. */
  dataDir: string;
  /** The owner's GitHub ID, the author of session files saved without one. */
  ownerId: number;
  database: Pick<PostgresStore, "importSessions">;
  /** Receives the counts, a skip or a failed rename: names, numbers and codes only. */
  log: (line: string) => void;
  /** Clock for the rename stamp (tests). Default Date.now. */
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
 * Imports `<dataDir>/sessions/` when the folder exists and the database has
 * no sessions. Rejects with a StoreError (the files stay as they were) when they cannot be read
 * or the transaction fails; a rename that fails after the commit only logs.
 */
export async function importFiles({ dataDir, ownerId, database, log, now = Date.now }: ImportOptions): Promise<ImportResult> {
  const folder = join(dataDir, "sessions");
  try {
    await stat(folder);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "no-files";
    throw new StoreError(codeOf(error));
  }
  const sessions = await createFileStore(folder, { ownerId, log, now }).loadAll();
  const imported = await database.importSessions(sessions);
  if (imported === undefined) {
    log("store import: skipped; the database already has sessions");
    return "skipped";
  }
  log(`store import: ${imported.sessions} sessions, ${imported.messages} messages`);
  const to = `sessions.imported-${stampOf(now())}`;
  const renamed: string[] = [];
  try {
    await rename(folder, join(dataDir, to));
    renamed.push(to);
  } catch (error) {
    log(`store import: could not rename sessions to ${to} (${codeOf(error)}); the rows are imported and will not be imported again`);
  }
  return { imported, renamed };
}
