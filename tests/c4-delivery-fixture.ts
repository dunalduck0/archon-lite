import type { DeliveryFixture } from '../src/server/delivery-status.ts';
import { importedId, nativeId } from './c4-upgrade-v04.ts';

export const deliveryRows = [
  { id: 'demo-pr-12', state: 'open', checks: [{ name: 'build', state: 'passed' }, { name: 'test', state: 'pending' }] },
  { id: 'demo-pr-34', state: 'merged', checks: [{ name: 'test', state: 'passed' }] },
] as const;

export function scriptedDelivery(beforeRestart: boolean): DeliveryFixture {
  let nativeReads = 0;
  return id => {
    if (id === importedId) return { rows: [] };
    if (id !== nativeId || (++nativeReads === 3 && beforeRestart)) return undefined;
    return { rows: deliveryRows };
  };
}
