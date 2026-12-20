import type { DeliveryFixture } from '../src/server/delivery-status.ts';
import { importedId, nativeId } from './c4-upgrade-v04.ts';

export const deliveryRows = [
  { id: 'demo-pr-34', state: 'merged', checks: [{ name: 'test', state: 'passed' }] },
] as const;
export const readyRowId = 'demo-pr-12';
export const deliverySlots = new Map([[nativeId, [readyRowId]]]);

export function readyDeliveryRow(generation = 12) {
  const head = `demo-head-${generation}`;
  return {
    id: readyRowId, state: 'open',
    checks: [{ name: 'build', state: 'passed', head }, { name: 'test', state: 'passed', head }],
    evidence: { owner: 'alice', head, generation,
      approval: { head, state: 'approved' }, threads: { head, state: 'clean' } },
  };
}

export function scriptedDelivery(beforeRestart: boolean): DeliveryFixture {
  let nativeReads = 0;
  return id => {
    if (id === importedId) return { rows: [] };
    if (id !== nativeId || (++nativeReads === 3 && beforeRestart)) return undefined;
    // Read 5 is the first POST. The browser test also proves one attempt
    // never reaches this source, and a later acknowledged-at-server POST does.
    const generation = !beforeRestart ? 13 : nativeReads < 5 ? 12 : nativeReads < 13 ? 13 : 14;
    return { rows: [readyDeliveryRow(generation), ...deliveryRows] };
  };
}
