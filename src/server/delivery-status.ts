export type DeliveryFixture = (sessionId: string) => unknown;

const states = ['draft', 'open', 'merged', 'closed'] as const;
const names = ['build', 'test'] as const;
const outcomes = ['pending', 'passed', 'failed'] as const;
type Check = { name: (typeof names)[number]; state: (typeof outcomes)[number] };
type Row = { id: string; state: (typeof states)[number]; checks: Check[] };

const member = <T extends string>(choices: readonly T[], value: unknown): value is T =>
  choices.some(choice => choice === value);
const own = (value: object, key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;

function record(value: unknown, ...keys: string[]): value is object {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function bounded(value: unknown, max: number) {
  if (!Array.isArray(value)) return undefined;
  const length = own(value, 'length');
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > max ||
      Reflect.ownKeys(value).length !== length + 1) return undefined;
  return Array.from({ length }, (_, index) => own(value, String(index)));
}

export function readDelivery(source: DeliveryFixture | undefined, sessionId: string): { rows: Row[] } | undefined {
  try {
    const snapshot = source?.(sessionId);
    if (!record(snapshot, 'rows')) return undefined;
    const entries = bounded(own(snapshot, 'rows'), 3);
    if (!entries) return undefined;
    const rows: Row[] = [];
    for (const entry of entries) {
      if (!record(entry, 'id', 'state', 'checks')) return undefined;
      const id = own(entry, 'id');
      const state = own(entry, 'state');
      const rawChecks = bounded(own(entry, 'checks'), 2);
      if (typeof id !== 'string' || !/^demo-pr-[0-9]{1,3}$/.test(id) || rows.some(row => row.id === id) ||
          !member(states, state) || !rawChecks) return undefined;
      const checks: Check[] = [];
      for (const raw of rawChecks) {
        if (!record(raw, 'name', 'state')) return undefined;
        const name = own(raw, 'name');
        const outcome = own(raw, 'state');
        if (!member(names, name) || !member(outcomes, outcome) || checks.some(check => check.name === name)) return undefined;
        checks.push({ name, state: outcome });
      }
      rows.push({ id, state, checks });
    }
    return { rows };
  } catch {
    // An unavailable or malformed stand-in never exposes its diagnostics.
    return undefined;
  }
}
