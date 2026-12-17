import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const peers = [
  ['archon-lite', 'archon_app'],
  ['archon-migrator', 'archon_migrator'],
  ['archon-admin', 'archon_admin'],
] as const;

function rules(name: string): string[][] {
  return readFileSync(`deploy/postgres/${name}.conf`, 'utf8')
    .split(/\r?\n/)
    .map(line => line.replace(/#.*/, '').trim())
    .filter(Boolean)
    .map(line => line.split(/\s+/));
}

it('A-05: ships only the ordered peer rules, no fixture or fallback login', () => {
  expect(rules('pg_hba')).toEqual([
    ...peers.map(([, role]) => ['local', 'archon_lite', role, 'peer', 'map=archon_local']),
    ['local', 'all', 'all', 'reject'],
  ]);
  expect(rules('pg_ident')).toEqual(peers.map(([os, role]) => ['archon_local', os, role]));
});
