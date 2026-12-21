import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exchange } from '../src/server/oauth-pr-recovery.ts';
import { binding, candidate, complete, reply, standIn, ticket } from './c4-pr-recovery-fixture.ts';

const exact = candidate();
const pr = { id: exact.id, number: exact.number };
const changed = [
  { correlation: ticket.version }, { author: 102 }, { repositoryId: 302 },
  { repository: 'c4-fixture/other' }, { source: 'refs/heads/other' },
  { base: 'refs/heads/other' }, { head: 'b'.repeat(40) },
];

test('PR recovery transport accepts only the exact correlated open ACK', async () => {
  const run = async open => {
    const { transport, counts } = standIn({ open });
    const result = await exchange(transport, 'open', binding, ticket);
    assert.deepEqual(counts, { open: 1, lookup: 0 });
    return result;
  };
  assert.deepEqual(await run(async () => reply(exact)), pr);
  for (const change of [...changed, { id: '501' }, { number: 0 }, { number: 2 ** 53 }]) {
    assert.equal(await run(async () => reply({ ...exact, ...change })), undefined);
  }
  assert.equal(await run(async () => { throw Error('lost ACK'); }), undefined);
});

test('PR recovery validates the entire declared-complete all-state set', async () => {
  const run = async data => {
    const { transport, counts } = standIn({ lookup: async () => reply(data) });
    const result = await exchange(transport, 'lookup', binding, ticket);
    assert.deepEqual(counts, { open: 0, lookup: 1 });
    return result;
  };
  const unrelated = changed.map((change, i) => ({ ...exact, id: 600 + i, number: 20 + i, ...change }));
  assert.deepEqual(await run(complete([...unrelated, exact])), pr);
  for (const body of [
    complete(unrelated), complete([exact, { ...exact, id: 599, number: 13 }]),
    complete([exact, { ...unrelated[0], number: '13' }]),
    complete([exact, { source: exact.source, title: 'coincidence', time: 23 }]),
    { ...complete([exact]), complete: false }, { ...complete([exact]), state: 'open' },
    { candidates: [exact] }, { ...complete([exact]), next: '/page/2' },
  ]) assert.equal(await run(body), undefined);
});

test('PR recovery enforces inclusive candidate and streaming byte bounds, no redirects or pagination', async () => {
  const run = async response => {
    const { transport, counts } = standIn({ lookup: async () => response });
    const result = await exchange(transport, 'lookup', binding, ticket);
    assert.deepEqual(counts, { open: 0, lookup: 1 });
    return result;
  };
  const many = [exact, ...Array.from({ length: 20 }, (_, i) =>
    ({ ...exact, id: 600 + i, number: 20 + i, author: 102 }))];
  assert.deepEqual(await run(reply(complete(many.slice(0, 20)))), pr);
  assert.equal(await run(reply(complete(many))), undefined);
  const body = JSON.stringify(complete([exact]));
  for (const length of [65_536, 65_537]) {
    const padding = Buffer.alloc(length - Buffer.byteLength(body) - 2, 32);
    const response = new Response(new ReadableStream({ start(c) {
      c.enqueue(Buffer.from(`${body}\n`));
      c.enqueue(padding);
      c.enqueue(Buffer.from('\n'));
      c.close();
    } }));
    assert.deepEqual(await run(response), length === 65_536 ? pr : undefined);
  }
  const followed = new Response(body);
  Object.defineProperty(followed, 'redirected', { value: true });
  for (const response of [
    Response.redirect('https://invalid.example/'), new Response(body, { headers: { link: '</more>; rel="next"' } }),
    followed, new Response(body, { headers: { location: '/more' } }),
    new Response(body, { status: 206 }), new Response('{'), new Response(Buffer.from([0xc3, 0x28])),
  ]) assert.equal(await run(response), undefined);
});

test('PR recovery applies the deadline through end of body and discards late results', { timeout: 1_000 }, async () => {
  // Inject a controlled deadline; no wall-clock sleeps or live sockets.
  for (const mode of ['stall', 'late body', 'late response', 'complete']) {
    const clock = new AbortController();
    const entered = Promise.withResolvers();
    const slow = Promise.withResolvers();
    const body = Buffer.from(JSON.stringify(complete([exact])));
    let stream;
    let cancelled = false;
    const response = new Response(new ReadableStream({
      start(c) { stream = c; c.enqueue(body); },
      cancel() { cancelled = true; },
    }));
    const { transport, counts } = standIn({ async lookup(_b, _t, signal) {
      assert.equal(signal, clock.signal);
      entered.resolve();
      return mode === 'late response' ? slow.promise : response;
    } });
    const result = exchange(transport, 'lookup', binding, ticket, milliseconds => {
      assert.equal(milliseconds, 8_000);
      return clock.signal;
    });
    await entered.promise;
    await new Promise(resolve => setImmediate(resolve));
    if (mode === 'complete') stream.close();
    else {
      clock.abort();
      if (mode === 'late response') slow.resolve(response);
    }
    assert.deepEqual(await result, mode === 'complete' ? pr : undefined);
    if (mode === 'stall' || mode === 'late body') {
      assert.equal(cancelled, true);
      if (mode === 'late body') assert.throws(() => stream.close());
    }
    assert.deepEqual(counts, { open: 0, lookup: 1 });
  }
});
