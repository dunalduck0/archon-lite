import assert from 'node:assert/strict';
import test from 'node:test';
import { readDelivery } from '../src/server/delivery-status.ts';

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
