import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type DeliveryFixture = (sessionId: string) => unknown;
export type DeliverySlots = ReadonlyMap<string, readonly string[]>;

const states = ['draft', 'open', 'merged', 'closed'] as const;
const names = ['build', 'test'] as const;
const outcomes = ['pending', 'passed', 'failed'] as const;
const actors = ['alice', 'bob'] as const;
const approvals = ['approved', 'unapproved', 'unverified'] as const;
const threads = ['clean', 'unresolved', 'unverified'] as const;
const rowPattern = /^demo-pr-[0-9]{1,3}$/;
const headPattern = /^demo-head-[0-9]{1,8}$/;
const referencePattern = /^[A-Za-z0-9_-]{43}$/;
type Tag<T> = { head: string; state: T };
type Check = { name: (typeof names)[number]; state: (typeof outcomes)[number]; head?: string };
type Evidence = {
  owner: (typeof actors)[number]; head: string; generation: number;
  approval?: Tag<(typeof approvals)[number]>; threads?: Tag<(typeof threads)[number]>;
};
type Row = { id: string; state: (typeof states)[number]; checks: Check[]; evidence?: Evidence };
type Snapshot = { rows: Row[] };
type Confirmation = { rowId: string; head: string; reference: string };
type Receipt = { sessionId: string; rowId: string; head: string; message: string };

const member = <T extends string>(choices: readonly T[], value: unknown): value is T =>
  choices.some(choice => choice === value);
const own = (value: object, key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);

function record(value: unknown, keys: string[], optional: string[] = []): value is object {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  const present = Reflect.ownKeys(value);
  return (prototype === Object.prototype || prototype === null) &&
    keys.every(key => present.includes(key)) && present.every(key => typeof key === 'string' &&
      (keys.includes(key) || optional.includes(key)) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}

function bounded(value: unknown, max: number) {
  if (!Array.isArray(value)) return undefined;
  const length = own(value, 'length');
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > max ||
      Reflect.ownKeys(value).length !== length + 1) return undefined;
  return Array.from({ length }, (_, index) => own(value, String(index)));
}

function tag<T extends string>(raw: unknown, choices: readonly T[]): Tag<T> | undefined {
  if (!record(raw, ['head', 'state'])) return undefined;
  const head = own(raw, 'head');
  const state = own(raw, 'state');
  if (matches(head, headPattern) && member(choices, state)) return { head, state };
}

function evidence(raw: unknown): Evidence | undefined {
  if (!record(raw, ['owner', 'head', 'generation'], ['approval', 'threads'])) return undefined;
  const owner = own(raw, 'owner');
  const head = own(raw, 'head');
  const generation = own(raw, 'generation');
  const approval = tag(own(raw, 'approval'), approvals);
  const thread = tag(own(raw, 'threads'), threads);
  if (!member(actors, owner) || !matches(head, headPattern) ||
      typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1 ||
      (Object.hasOwn(raw, 'approval') && !approval) || (Object.hasOwn(raw, 'threads') && !thread)) return undefined;
  return { owner, head, generation, ...(approval && { approval }), ...(thread && { threads: thread }) };
}

export function readDelivery(source: DeliveryFixture | undefined, sessionId: string): Snapshot | undefined {
  try {
    const snapshot = source?.(sessionId);
    if (!record(snapshot, ['rows'])) return undefined;
    const entries = bounded(own(snapshot, 'rows'), 3);
    if (!entries) return undefined;
    const rows: Row[] = [];
    for (const entry of entries) {
      if (!record(entry, ['id', 'state', 'checks'], ['evidence'])) return undefined;
      const id = own(entry, 'id');
      const state = own(entry, 'state');
      const rawChecks = bounded(own(entry, 'checks'), 2);
      const proof = evidence(own(entry, 'evidence'));
      if (!matches(id, rowPattern) || rows.some(row => row.id === id) ||
          (Object.hasOwn(entry, 'evidence') && !proof) ||
          !member(states, state) || !rawChecks) return undefined;
      const checks: Check[] = [];
      for (const raw of rawChecks) {
        if (!record(raw, ['name', 'state'], ['head'])) return undefined;
        const name = own(raw, 'name');
        const outcome = own(raw, 'state');
        const head = own(raw, 'head');
        if (!member(names, name) || !member(outcomes, outcome) || checks.some(check => check.name === name)) return undefined;
        if (Object.hasOwn(raw, 'head')) {
          if (!matches(head, headPattern)) return undefined;
          checks.push({ name, state: outcome, head });
        } else checks.push({ name, state: outcome });
      }
      rows.push({ id, state, checks, ...(proof && { evidence: proof }) });
    }
    return { rows };
  } catch {
    // An unavailable or malformed stand-in never exposes its diagnostics.
    return undefined;
  }
}

export function deliveryConfirmation(raw: unknown): Confirmation | undefined {
  if (!record(raw, ['rowId', 'head', 'reference'])) return undefined;
  const rowId = own(raw, 'rowId');
  const head = own(raw, 'head');
  const reference = own(raw, 'reference');
  if (matches(rowId, rowPattern) && matches(head, headPattern) && matches(reference, referencePattern)) {
    return { rowId, head, reference };
  }
}

function readyHead(row: Row, actor: string) {
  const proof = row.evidence;
  if (row.state !== 'open' || proof?.owner !== actor) return undefined;
  const { head, approval, threads } = proof;
  if (names.every(name => row.checks.some(check => check.name === name && check.head === head && check.state === 'passed')) &&
      approval?.head === head && approval.state === 'approved' &&
      threads?.head === head && threads.state === 'clean') return head;
}

export function createDeliverySimulation(configured: DeliverySlots | undefined) {
  const key = randomBytes(32);
  const sessions = new Map<string, Map<string, { receipt: Receipt; reference: string } | undefined>>();
  for (const [session, rows] of configured ?? []) {
    if (rows.length > 3 || rows.some(row => !matches(row, rowPattern))) throw new Error('Invalid delivery configuration');
    sessions.set(session, new Map(rows.map(row => [row, undefined])));
  }
  // Evidence generations are owned by the trusted fixture and never reused for changed evidence.
  const reference = (session: string, row: Row) =>
    createHmac('sha256', key).update(JSON.stringify([session, row])).digest('base64url');
  return {
    project(snapshot: Snapshot, session: string, actor: string) {
      const slots = sessions.get(session);
      return { rows: snapshot.rows.map(row => {
        const receipt = slots?.get(row.id)?.receipt;
        if (receipt) return { ...row, receipt };
        return slots?.has(row.id) && readyHead(row, actor) ? { ...row, reference: reference(session, row) } : row;
      }) };
    },
    confirm(snapshot: Snapshot, session: string, actor: string, tuple: Confirmation) {
      const row = snapshot.rows.find(candidate => candidate.id === tuple.rowId);
      const slots = sessions.get(session);
      if (!row || !slots?.has(row.id) || readyHead(row, actor) !== tuple.head ||
          !timingSafeEqual(Buffer.from(reference(session, row)), Buffer.from(tuple.reference))) return undefined;
      const prior = slots.get(row.id);
      if (prior) return prior.reference === tuple.reference ? prior.receipt : undefined;
      const receipt = { sessionId: session, rowId: row.id, head: tuple.head,
        message: 'Simulated delivery recorded — no actual PR updated.' };
      slots.set(row.id, { receipt, reference: tuple.reference });
      return receipt;
    },
  };
}
