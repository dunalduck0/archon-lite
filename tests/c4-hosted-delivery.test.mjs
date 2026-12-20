import assert from 'node:assert/strict';
import test from 'node:test';
import * as delivery from '../src/server/delivery-status.ts';
const { readDelivery } = delivery;

const row = (id = 'demo-pr-1', state = 'draft', checks = []) => ({ id, state, checks });
const read = value => readDelivery(() => value, 'fixed');

test('delivery accepts empty and bounded snapshots, building fresh output for every enum', () => {
  assert.deepEqual(read({ rows: [] }), { rows: [] });
  const snapshot = { rows: [
    row('demo-pr-1', 'draft', [{ name: 'test', state: 'pending' }]),
    row('demo-pr-22', 'open'),
    row('demo-pr-333', 'merged', [{ name: 'build', state: 'passed' }, { name: 'test', state: 'failed' }]),
  ] };
  const result = read(snapshot);
  assert.deepEqual(result, snapshot);
  for (const [index, value] of result.rows.entries()) {
    assert.notEqual(value, snapshot.rows[index]);
    assert.notEqual(value.checks, snapshot.rows[index].checks);
    for (const [j, check] of value.checks.entries()) assert.notEqual(check, snapshot.rows[index].checks[j]);
  }
  assert.deepEqual(read({ rows: [row('demo-pr-0', 'closed')] }), { rows: [row('demo-pr-0', 'closed')] });
});

test('delivery refuses the whole result for invalid records, extra data or source failure', () => {
  let invoked = false;
  const hook = () => { invoked = true; return 'do not serialize'; };
  const check = { name: 'test', state: 'passed' };
  for (const invalid of [
    null, {}, { rows: null }, { rows: [], extra: true }, { rows: [], toJSON: hook },
    { rows: new Array(1) }, { rows: Object.assign([row()], { toJSON: hook }) },
    { rows: [row(), row()] }, { rows: [row(), row('demo-pr-2'), row('demo-pr-3'), row('demo-pr-4')] },
    ...[
      row('demo-pr-0000'), row('demo-pr-'), row('https://example.invalid/'), row('demo-pr-2\n'),
      row('demo-pr-2', 'user text'), { ...row('demo-pr-2'), extra: 'free text' },
      Object.defineProperty(row('demo-pr-2'), 'id', { get: hook }),
      row('demo-pr-2', 'draft', [check, check]),
      row('demo-pr-2', 'draft', [check, { name: 'build', state: 'pending' }, check]),
      row('demo-pr-2', 'draft', [{ ...check, name: 'arbitrary' }]),
      row('demo-pr-2', 'draft', [{ ...check, state: 'arbitrary' }]),
      row('demo-pr-2', 'draft', [{ ...check, toJSON: hook }]),
    ].map(invalidRow => ({ rows: [row(), invalidRow] })),
  ]) assert.equal(read(invalid), undefined);
  assert.equal(read(undefined), undefined);
  assert.equal(readDelivery(undefined, 'fixed'), undefined);
  assert.equal(readDelivery(() => { throw new Error('synthetic fixture diagnostics'); }, 'fixed'), undefined);
  assert.equal(invoked, false);
});

const head = 'demo-head-12';
const tag = (state, at = head) => ({ head: at, state });
const ready = {
  id: 'demo-pr-1', state: 'open', checks: [
    { name: 'build', ...tag('passed') }, { name: 'test', ...tag('passed') },
  ],
  evidence: { owner: 'alice', head, generation: 1, approval: tag('approved'), threads: tag('clean') },
};

test('delivery accepts and copies bounded head-tagged evidence', () => {
  const snapshot = { rows: [ready] };
  const projected = read(snapshot);
  assert.deepEqual(projected, snapshot);
  assert.notEqual(projected.rows[0].evidence.approval, ready.evidence.approval);
  for (const evidence of [
    { ...ready.evidence, owner: 'charlie' }, { ...ready.evidence, head: 'demo-head-123456789' },
    { ...ready.evidence, generation: 0 }, { ...ready.evidence, generation: 1.5 },
    { ...ready.evidence, generation: Number.MAX_SAFE_INTEGER + 1 },
    { ...ready.evidence, extra: true }, { ...ready.evidence, threads: tag('arbitrary') },
    { ...ready.evidence, approval: { ...tag('approved'), extra: true } },
  ]) assert.equal(read({ rows: [row('demo-pr-2'), { ...ready, evidence }] }), undefined);
});

test('only the current ready owner can record a bounded, process-local receipt', () => {
  assert.equal(typeof delivery.createDeliverySimulation, 'function', 'fixture has no owner confirmation action');
  let entry = ready;
  const source = () => ({ rows: [entry] });
  const slots = new Map([['fixed', ['demo-pr-1']], ['other', ['demo-pr-1']]]);
  const app = delivery.createDeliverySimulation(slots);
  const readAs = (actor = 'alice', session = 'fixed') => app.project(delivery.readDelivery(source, session), session, actor).rows[0];
  assert.equal(readAs('bob').reference, undefined);
  assert.equal(readAs('alice', 'unconfigured').reference, undefined);
  for (const unready of [
    row(), { ...ready, state: 'closed' }, { ...ready, checks: ready.checks.slice(1) },
    ...['build', 'test'].flatMap(name => [
      { state: 'pending' }, { state: 'failed' }, { head: undefined }, { head: 'demo-head-13' },
    ].map(change => ({ ...ready, checks: ready.checks.map(check => {
      if (check.name !== name) return check;
      const next = { ...check, ...change };
      if (next.head === undefined) delete next.head;
      return next;
    }) }))),
    ...['approval', 'threads'].flatMap(field => [
      undefined, tag('unverified'), tag(field === 'approval' ? 'unapproved' : 'unresolved'),
      tag(ready.evidence[field].state, 'demo-head-13'),
    ].map(value => {
      const evidence = { ...ready.evidence };
      if (value === undefined) delete evidence[field];
      else evidence[field] = value;
      return { ...ready, evidence };
    })),
  ]) {
    entry = unready;
    assert.equal(readAs().reference, undefined);
  }
  entry = ready;
  const tuple = { rowId: ready.id, head, reference: readAs().reference };
  assert.match(tuple.reference, /^[A-Za-z0-9_-]{43}$/);
  const confirm = (actor = 'alice', session = 'fixed', input = tuple, instance = app) =>
    instance.confirm(delivery.readDelivery(source, session), session, actor, input);
  assert.equal(confirm('bob'), undefined);
  assert.equal(confirm('alice', 'other'), undefined);
  assert.equal(confirm('alice', 'fixed', { ...tuple, rowId: 'demo-pr-2' }), undefined);
  assert.equal(confirm('alice', 'fixed', tuple, delivery.createDeliverySimulation(slots)), undefined);
  entry = { ...ready, evidence: { ...ready.evidence, generation: 2 } };
  assert.equal(confirm(), undefined);
  const current = { ...tuple, reference: readAs().reference };
  const result = confirm('alice', 'fixed', current);
  assert.deepEqual(result, {
    sessionId: 'fixed', rowId: tuple.rowId, head, message: 'Simulated delivery recorded — no actual PR updated.',
  });
  assert.deepEqual(confirm('alice', 'fixed', current), result);
  assert.deepEqual(readAs('bob').receipt, result);
  assert.equal(readAs().reference, undefined);
  entry = { ...entry, evidence: { ...entry.evidence, generation: 3 } };
  assert.equal(confirm('alice', 'fixed', current), undefined);
  assert.deepEqual(readAs().receipt, result);
});
