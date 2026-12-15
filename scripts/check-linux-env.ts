import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function assertLinuxEnvironment(
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'linux') {
    throw new Error(
      `BLOCKER: non-Linux execution environment — Archon-Lite verification gates MUST run on Linux (detected platform: ${platform}). Run on Ubuntu 26 Server, a Linux dev container, or the Ubuntu GitHub Actions CI runner.`,
    );
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  try {
    assertLinuxEnvironment(process.platform);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    process.exit(1);
  }
}
