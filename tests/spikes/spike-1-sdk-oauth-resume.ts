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
  const cliPath = process.env.SPIKE_COPILOT_CLI_PATH?.trim();
  if (!githubToken || !githubUserId || !cliPath) {
    console.error('Require SPIKE_GITHUB_TOKEN, numeric SPIKE_GITHUB_USER_ID and absolute SPIKE_COPILOT_CLI_PATH.');
    process.exitCode = 1;
    return;
  }

  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const result = await runSdkProbe({
      githubToken, githubUserId, cliPath,
      model: process.env.SPIKE_MODEL?.trim() || undefined,
      signal: stop.signal,
    });
    console.log(JSON.stringify(result));
    console.error('Coding blocked: direct tools lack trusted turn attribution; idle and pending snapshots cannot prove drain.');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('SDK probe failed; coding blocked.');
    process.exitCode = 1;
  });
}
