import { existsSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fixture } from './inputs.fixture.js';

it('Inputs C-04 A-06: only the operator recipe can publish, once, from the approved registry', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.cleanup);
  expect(await f.prepare('--agent')).toEqual({ code: 1, output: 'Operator preparation refused.\n' });
  expect(f.requests).toEqual([]);
  expect(readdirSync(f.root)).toEqual(['approval.json', 'inputs']);
  expect(await f.prepare()).toEqual({ code: 0, output: 'Sealed inputs verified.\n' });
  expect(await f.prepare()).toEqual({ code: 0, output: 'Sealed inputs verified.\n' });
  expect(f.requests).toEqual(['GET /example/-/example-1.0.0.tgz anonymous']);
  expect(existsSync(f.marker)).toBe(false);
  expect(readdirSync(f.root)).toHaveLength(4);
  expect(readdirSync(f.root)).toEqual(expect.arrayContaining([
    expect.stringMatching(/^[a-f0-9]{64}\.sha256$/),
    expect.stringMatching(/^[a-f0-9]{64}\.tree$/),
    'approval.json', 'inputs',
  ]));
});
