import assert from 'node:assert/strict';
import { denyPermission, qualifyHostedLogin, qualifyRestrictions } from '../src/model/copilot.ts';
import { ModelUnavailable } from '../src/model/contract.ts';

try {
  const qualification = await qualifyRestrictions(AbortSignal.timeout(45_000));
  // Directly verify the exact policy function wired into createSession. No
  // off-model probe asks this zero-tool session to execute a real capability.
  const result = await denyPermission({
    kind: 'custom-tool', toolName: 'c4-synthetic', toolDescription: 'Synthetic permission fixture',
  }, { sessionId: 'c4-probe' });
  assert.equal(result.kind, 'denied-by-rules');
  console.log(`CLI 1.0.129 / SDK 2.0.13-preview.3: protocol 4; empty tools and MCP; isolated non-Git workspace; manual permission posture.`);
  console.log('The production authentication check rejected the isolated runtime without login.');
  console.log(`Local session event log count before any message: ${qualification.localEventLogs}. No model call.`);
  console.log('Permission callback verified directly, not through a permission event from the CLI.');
  if (process.platform === 'linux' && process.argv.includes('--authenticated')) {
    await qualifyHostedLogin(AbortSignal.timeout(45_000));
    console.log('Explicit Linux operator login and authenticated restricted session preflight passed. No model call.');
  }
} catch (error) {
  const stage = error instanceof ModelUnavailable ? error.message : '';
  console.error(`Restriction verification failed (${stage || 'preflight'}). No prompt sent.`);
  process.exitCode = 1;
}
