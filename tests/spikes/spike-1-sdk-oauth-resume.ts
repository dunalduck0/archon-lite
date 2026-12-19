/** Human-only direct tool experiment. The historical filename is the documented entry point. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSdkProbe } from '../../src/orchestrator/sdk-client.js';

async function main(): Promise<void> {
  if (!process.argv.includes('--live')) {
    console.log('Offline: no SDK started. The authorized human probe requires --live.');
    return;
  }
  const githubToken = process.env.SPIKE_GITHUB_TOKEN?.trim();
  const githubUserId = process.env.SPIKE_GITHUB_USER_ID?.trim();
  if (!githubToken || !githubUserId) {
    console.error('Require SPIKE_GITHUB_TOKEN and numeric SPIKE_GITHUB_USER_ID.');
    process.exitCode = 1;
    return;
  }

  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const result = await runSdkProbe({
      githubUserId,
      target: { kind: 'live', githubToken, model: process.env.SPIKE_MODEL?.trim() || undefined },
      signal: stop.signal,
    });
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('SDK probe failed during setup or teardown.');
    process.exitCode = 1;
  });
}
