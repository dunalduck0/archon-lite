import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observationQuery, memoryObservationQuery } from '../scripts/ubuntu.js';

const a = '12345678-1234-4234-8234-123456789abc';
const b = '87654321-4321-4321-8321-cba987654321';

test('A-06 A-10 T-11 independent SQL observes notes and Memory with session IDs only', () => {
  const session = observationQuery(a);
  assert.match(session, /c5_session_notes/);
  assert.match(session, /ordinal/);
  assert.match(session, /author/);
  assert.doesNotMatch(session, /content_hash|nonce/);
  const memory = memoryObservationQuery([a, b]);
  assert.match(memory, /c5_memory_entries/);
  assert.match(memory, /c5_memory_requests/);
  assert.match(memory, /source_run_id/);
  assert.match(memory, /result/);
  assert.ok(memory.includes(a) && memory.includes(b));
  assert.doesNotMatch(memory, /nonce|content_hash/);
  assert.throws(() => memoryObservationQuery([]), /session/);
  assert.throws(() => memoryObservationQuery([a, "x' OR true"]), /session/);
});
