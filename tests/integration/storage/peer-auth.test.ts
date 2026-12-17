import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { withPeerFixture } from './peer-fixture.js';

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

it('A-05: authenticates distinct Linux peers and refuses swapped and unmapped logins', async () => {
  await withPeerFixture('logins', fixture => {
    const uids = new Set<string>();
    for (const [os, role] of peers) {
      uids.add(fixture.uid(os));
      expect(fixture.query(os, role, 'SELECT current_user')).toBe(role);
      for (const [other] of peers) {
        if (other !== os) expect(() => fixture.query(other, role, 'SELECT 1')).toThrow(/peer authentication failed/i);
      }
      expect(() => fixture.query('unmapped', role, 'SELECT 1')).toThrow(/peer authentication failed/i);
    }
    expect(uids.size).toBe(3);
    expect(fixture.query('archon-lite', 'archon_app', 'SHOW listen_addresses')).toBe('');
    expect(fixture.hasTcpListener()).toBe(false);
  });
});
