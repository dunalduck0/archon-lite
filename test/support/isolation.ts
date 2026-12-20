// A-08 guard: offline and browser tests use only disposable data folders in the system
// temporary directory, never the default ./data, the checkout or a real Copilot home.
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../..");
const TEST_PREFIX = "archon-lite-test-";

function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Throws unless path lies in a disposable test folder in the temp directory, away from real data. */
export function assertTestFolder(path: string): void {
  const full = resolve(path);
  const forbidden = [repoRoot, join(homedir(), ".copilot"), resolve("data")];
  if (forbidden.some((real) => inside(full, real))) {
    throw new Error(`test isolation: ${full} is real data, a Copilot home or inside the checkout`);
  }
  const rel = relative(resolve(tmpdir()), full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || !rel.startsWith(TEST_PREFIX)) {
    throw new Error(`test isolation: ${full} is not a disposable test folder in the temp directory`);
  }
}

export interface TestDataDir {
  dir: string;
  remove(): Promise<void>;
}

/** A new empty data folder for one test server or process. */
export async function testDataDir(): Promise<TestDataDir> {
  const dir = await mkdtemp(join(tmpdir(), TEST_PREFIX));
  assertTestFolder(dir);
  return { dir, remove: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) };
}
