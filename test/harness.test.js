import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ubuntu from '../scripts/ubuntu.js';
import { readFile } from 'node:fs/promises';
const { observationQuery, memoryObservationQuery } = ubuntu;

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

test('A-06 A-10 A-11 T-15 independent artifact SQL and Bob HTTP never receive Edge nonce or expected IDs', async () => {
  assert.equal(typeof ubuntu.artifactObservationQuery, 'function', 'session-only artifact SQL observation is missing');
  const query = ubuntu.artifactObservationQuery(a);
  assert.ok(query.includes(a));
  for (const field of ['c5_artifacts', 'session_id', 'run_id', 'request_id', 'actor_id', 'actor_login', 'title', 'type', 'content', 'created_at', 'ordinal']) assert.ok(query.includes(field), field);
  assert.doesNotMatch(query, /nonce|content_hash|title_hash|c5_memory/);
  assert.throws(() => ubuntu.artifactObservationQuery("x' OR true"), /session/);
  assert.throws(() => ubuntu.artifactObservationQuery([a]), /session/);
  assert.equal(typeof ubuntu.observeArtifacts, 'function');
  assert.equal(typeof ubuntu.observePostgresArtifacts, 'function');
  const scripts = await readFile(new URL('../scripts/ubuntu.js', import.meta.url), 'utf8');
  const remote = await readFile(new URL('../scripts/ubuntu-remote.js', import.meta.url), 'utf8');
  assert.match(scripts, /observe-artifacts/);
  assert.match(remote, /\/api\/sessions\/\$\{session\}\/artifacts/);
  assert.match(remote, /observerCookie/);
  assert.match(remote, /account=bob/);
  assert.doesNotMatch(remote, /nonce|expected artifact/i);
  const integration = await readFile(new URL('./ubuntu.js', import.meta.url), 'utf8');
  assert.match(integration, /await flow5\(\)/);
  assert.match(integration, /await flow5Recovery\(artifactFlow\)/);
  assert.match(integration, /await flow5Recovery\(artifactFlow, true\)/);
  assert.match(integration, /await observePostgresArtifacts\(main\.id, artifactFlow\.session\)/);
  assert.match(integration, /hostile\.invalid/);
  assert.match(integration, /\/api\/sessions\/\$\{session\}\/artifacts/);
});
