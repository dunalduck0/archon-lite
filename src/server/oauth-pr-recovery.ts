import { randomUUID } from 'node:crypto';
import pg from 'pg';

// Isolated disposable harness contract. No production callers or network client.
export type Binding = Readonly<{
  run: string; attempt: string; author: number; session: string;
  repositoryId: number; repository: string; source: string; base: string; head: string;
}>;
export type Ticket = Readonly<{ version: string; correlation: string }>;
export type Candidate = Pick<Binding, 'author' | 'repositoryId' | 'repository' | 'source' | 'base' | 'head'> &
  Readonly<{ correlation: string; id: number; number: number }>;
export type Association = Readonly<{ id: number; number: number }>;
export type StandIn = Readonly<{
  open(binding: Binding, ticket: Ticket, signal: AbortSignal): Promise<Response>;
  lookup(binding: Binding, ticket: Ticket, signal: AbortSignal): Promise<Response>;
}>;
export type Outcome =
  | { synthetic: true; status: 'blocked' }
  | { synthetic: true; status: 'unconfirmed'; ticket: Ticket }
  | { synthetic: true; status: 'settled'; pr: Association };
export type Stage = 'install' | 'intent' | 'consume' | 'settle' | 'read';
export type Settings = Readonly<{ database: string; port: number; user: string; password: string }>;
export type Probes = Readonly<{
  wire?(stage: Stage, client: pg.Client): void;
  beforeCommit?(stage: Stage): Promise<void>;
  afterCommit?(stage: Stage): void;
}>;

const coordinates = ['author', 'repositoryId', 'repository', 'source', 'base', 'head'] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const literal = (x: unknown, pattern: RegExp): x is string =>
  typeof x === 'string' && pattern.test(x) && !/[\r\n]/.test(x);
const ref = /^refs\/heads\/[a-z0-9]+(?:[\/_-][a-z0-9]+)*$/;
function shape(x: unknown, keys: readonly string[]): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype &&
    Reflect.ownKeys(x).length === keys.length && keys.every(key => {
      const property = Object.getOwnPropertyDescriptor(x, key);
      return property?.enumerable === true && Object.hasOwn(property, 'value');
    });
}
function validCoordinates(x: Record<string, unknown>) {
  return positive(x.author) && positive(x.repositoryId) &&
    literal(x.repository, /^c4-fixture\/[a-z0-9-]{1,64}$/) &&
    literal(x.source, ref) && x.source.length <= 128 &&
    literal(x.base, ref) && x.base.length <= 128 && literal(x.head, /^[a-f0-9]{40}$/);
}
function validBinding(x: unknown): x is Binding {
  return shape(x, ['run', 'attempt', 'session', ...coordinates]) && validCoordinates(x) &&
    literal(x.run, /^synthetic-run-[a-z0-9-]{1,64}$/) &&
    literal(x.attempt, /^synthetic-attempt-[a-z0-9-]{1,64}$/) &&
    literal(x.session, /^synthetic-session-[a-z0-9-]{1,64}$/);
}
function validTicket(x: unknown): x is Ticket {
  return shape(x, ['version', 'correlation']) && literal(x.version, uuid) && literal(x.correlation, uuid);
}
function validCandidate(x: unknown): x is Candidate {
  return shape(x, ['correlation', 'id', 'number', ...coordinates]) && validCoordinates(x) &&
    literal(x.correlation, uuid) && positive(x.id) && positive(x.number);
}
function select(body: unknown, operation: keyof StandIn, binding: Binding, ticket: Ticket) {
  const matches = (x: Candidate) => x.correlation === ticket.correlation &&
    coordinates.every(key => x[key] === binding[key]);
  if (operation === 'open') return validCandidate(body) && matches(body) ? body : undefined;
  if (!shape(body, ['complete', 'state', 'candidates']) || body.complete !== true || body.state !== 'all' ||
      !Array.isArray(body.candidates) || body.candidates.length > 20) return;
  const ids = new Set<number>();
  const numbers = new Set<string>();
  let match: Candidate | undefined;
  for (const x of body.candidates) {
    if (!validCandidate(x)) return;
    const number = `${x.repositoryId}:${x.number}`;
    if (ids.has(x.id) || numbers.has(number)) return;
    ids.add(x.id);
    numbers.add(number);
    if (matches(x)) {
      if (match) return;
      match = x;
    }
  }
  return match;
}

export async function exchange(
  standIn: StandIn, operation: keyof StandIn, binding: Binding, ticket: Ticket,
  deadline: (milliseconds: number) => AbortSignal = AbortSignal.timeout,
): Promise<Association | undefined> {
  if (!validBinding(binding) || !validTicket(ticket) || (operation !== 'open' && operation !== 'lookup')) return;
  binding = Object.freeze({ ...binding });
  ticket = Object.freeze({ ...ticket });
  const maxBytes = 65_536;
  const started = performance.now();
  const maxMs = 8_000;
  const signal = deadline(maxMs);
  const expired = () => signal.aborted || performance.now() - started > maxMs;
  const stopped = Promise.withResolvers<undefined>();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const abort = () => {
    stopped.resolve(undefined);
    void reader?.cancel().catch(() => {});
  };
  if (expired()) return;
  signal.addEventListener('abort', abort, { once: true });
  try {
    const response = await Promise.race([
      standIn[operation](binding, ticket, signal).then(result => {
        if (expired()) {
          void result.body?.cancel().catch(() => {});
          return;
        }
        return result;
      }), stopped.promise,
    ]);
    if (!response) return;
    reader = response.body?.getReader();
    if (expired() || !reader || response.status !== 200 || response.redirected ||
        ['link', 'location', 'content-range'].some(key => response.headers.has(key))) return;
    const bytes = new Uint8Array(maxBytes);
    let length = 0;
    while (true) {
      const part = await reader.read();
      if (expired()) return;
      if (part.done) break;
      if (!(part.value instanceof Uint8Array) || length + part.value.byteLength > maxBytes) return;
      bytes.set(part.value, length);
      length += part.value.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    const pr = select(body, operation, binding, ticket);
    return pr && !expired() ? { id: pr.id, number: pr.number } : undefined;
  } catch {
    return undefined;
  } finally {
    signal.removeEventListener('abort', abort);
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

const table = 'public.c4_pr_recovery_v1';
const marker = 'c4 disposable synthetic PR recovery v1';
const columns = [
  'run:text:true', 'version:uuid:true', 'correlation:uuid:true', 'binding:jsonb:true',
  'repository_id:bigint:true', 'consumed:boolean:true', 'pr_id:bigint:false', 'pr_number:bigint:false',
];
const constraints = [
  'c4_pr_recovery_id:UNIQUE (pr_id)',
  'c4_pr_recovery_number:UNIQUE (repository_id, pr_number)',
  'c4_pr_recovery_run:PRIMARY KEY (run)',
];
const blocked = (): Outcome => ({ synthetic: true, status: 'blocked' });

async function assertCatalog(client: pg.Client) {
  const { rows } = await client.query<{ valid: boolean }>(`SELECT
    c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition AND
    c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AND c.relacl IS NULL AND
    NOT (c.relhasrules OR c.relhastriggers OR c.relrowsecurity OR c.relforcerowsecurity) AND
    obj_description(c.oid, 'pg_class')=$2 AND
    NOT EXISTS (SELECT FROM pg_inherits WHERE inhrelid=c.oid OR inhparent=c.oid) AND
    NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=c.oid) AND
    $3::text[] = ARRAY(SELECT attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull
      FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped ORDER BY attnum) AND
    NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND
      (attisdropped OR atthasdef OR attidentity<>'' OR attgenerated<>'' OR attacl IS NOT NULL)) AND
    $4::text[] = ARRAY(SELECT conname || ':' || pg_get_constraintdef(oid)
      FROM pg_constraint WHERE conrelid=c.oid AND convalidated AND NOT condeferrable ORDER BY conname) AND
    (SELECT count(*) FROM pg_constraint WHERE conrelid=c.oid) = cardinality($4::text[]) AND
    (SELECT count(*) FROM pg_index i JOIN pg_constraint k ON k.conindid=i.indexrelid AND k.conrelid=c.oid
      WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique) = 3 AND
    (SELECT count(*) FROM pg_index WHERE indrelid=c.oid) = 3 AS valid
    FROM pg_class c WHERE c.oid=to_regclass($1)`, [table, marker, columns, constraints]);
  if (rows[0]?.valid !== true) throw new Error('incompatible synthetic catalog');
}

type IntentRow = Ticket & { consumed: boolean; id: number | null; number: number | null };
const returning = 'version, correlation, consumed, pr_id::float8 AS id, pr_number::float8 AS number';
const pending = `run=$1 AND binding=$2::jsonb AND repository_id=$3 AND version=$4 AND correlation=$5
  AND consumed=$6 AND pr_id IS NULL AND pr_number IS NULL`;
const scoped = (binding: Binding, ticket: Ticket, consumed: boolean) =>
  [binding.run, binding, binding.repositoryId, ticket.version, ticket.correlation, consumed];
const unconfirmed = (ticket: Ticket): Outcome => ({ synthetic: true, status: 'unconfirmed', ticket });
const settled = (pr: Association): Outcome => ({ synthetic: true, status: 'settled', pr });

export function disposableRecovery(settings: Settings, standIn: StandIn, probes: Probes = {}) {
  const config = Object.freeze({ ...settings });
  async function transaction<T>(stage: Stage, action: (client: pg.Client) => Promise<T>): Promise<T | undefined> {
    if (!literal(config.database, /^c4-pg-[a-f0-9]{16}$/) || config.port !== 4435 ||
        config.user !== 'postgres' || !literal(config.password, /^[a-f0-9]{64}$/)) return;
    const client = new pg.Client({
      database: config.database, port: config.port, user: config.user, password: config.password,
      host: '127.0.0.1', ssl: false, application_name: 'c4-pr-recovery',
      connectionTimeoutMillis: 1_500, query_timeout: 3_000, statement_timeout: 2_500,
      lock_timeout: 500, idle_in_transaction_session_timeout: 6_000,
      options: '-c search_path=pg_catalog -c synchronous_commit=on',
    });
    client.on('error', () => {});
    try {
      probes.wire?.(stage, client);
      await client.connect();
      if ((await client.query(stage === 'read' ? 'BEGIN READ ONLY' : 'BEGIN')).command !== 'BEGIN') return;
      if (stage !== 'install') {
        // Keep DDL out between catalog verification and the write/read.
        await client.query(`LOCK TABLE ${table} IN ${stage === 'read' ? 'ACCESS SHARE' : 'ROW EXCLUSIVE'} MODE`);
        await assertCatalog(client);
      }
      const result = await action(client);
      await probes.beforeCommit?.(stage);
      if ((await client.query('COMMIT')).command !== 'COMMIT') return;
      return result;
    } catch {
      return undefined;
    } finally {
      await client.end();
    }
  }

  async function install() {
    return (await transaction('install', async client => {
      const { rows } = await client.query<{ empty: boolean }>(`SELECT
        pg_try_advisory_xact_lock(315033) AND current_database()=$1 AND
        current_setting('server_version_num')::int BETWEEN 170000 AND 179999 AND
        current_setting('fsync')='on' AND current_setting('synchronous_commit')='on' AND
        NOT EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN
          ('public', 'information_schema', 'pg_catalog', 'pg_toast')) AND
        NOT EXISTS (SELECT FROM pg_depend WHERE refclassid='pg_namespace'::regclass
          AND refobjid='public'::regnamespace) AND
        NOT EXISTS (SELECT FROM pg_extension WHERE extname<>'plpgsql') AS empty`, [config.database]);
      if (rows[0]?.empty !== true) return false;
      await client.query(`CREATE TABLE ${table} (
        run text CONSTRAINT c4_pr_recovery_run PRIMARY KEY, version uuid NOT NULL, correlation uuid NOT NULL,
        binding jsonb NOT NULL, repository_id bigint NOT NULL, consumed boolean NOT NULL,
        pr_id bigint, pr_number bigint,
        CONSTRAINT c4_pr_recovery_id UNIQUE (pr_id),
        CONSTRAINT c4_pr_recovery_number UNIQUE (repository_id, pr_number)
      )`);
      await client.query(`COMMENT ON TABLE ${table} IS '${marker}'`);
      await assertCatalog(client);
      return (await client.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount === 0;
    })) === true;
  }

  function readback(input: Binding): Promise<Outcome> {
    if (!validBinding(input)) return Promise.resolve(blocked());
    const binding = { ...input };
    return transaction('read', async client => {
      const { rows: [row] } = await client.query<IntentRow>(`SELECT ${returning} FROM ${table}
        WHERE run=$1 AND binding=$2::jsonb AND repository_id=$3`, [binding.run, binding, binding.repositoryId]);
      if (!row) return blocked();
      const ticket = { version: row.version, correlation: row.correlation };
      if (!validTicket(ticket) || typeof row.consumed !== 'boolean') return blocked();
      if (positive(row.id) && positive(row.number)) return settled({ id: row.id, number: row.number });
      return row.id === null && row.number === null && !row.consumed ? unconfirmed(ticket) : blocked();
    }).then(result => result ?? blocked());
  }

  async function open(input: Binding): Promise<Outcome> {
    if (!validBinding(input)) return blocked();
    const binding = Object.freeze({ ...input });
    const ticket = Object.freeze({ version: randomUUID(), correlation: randomUUID() });
    const inserted = await transaction('intent', async client => {
      const result = await client.query(`INSERT INTO ${table} (run, version, correlation, binding, repository_id, consumed)
        VALUES ($1,$2,$3,$4,$5,false) ON CONFLICT (run) DO NOTHING`,
      [binding.run, ticket.version, ticket.correlation, binding, binding.repositoryId]);
      return result.rowCount === 1;
    });
    if (!inserted) return blocked();
    try { probes.afterCommit?.('intent'); } catch { return blocked(); }
    const pr = await exchange(standIn, 'open', binding, ticket);
    return pr ? attach(binding, ticket, false, pr) : unconfirmed(ticket);
  }

  async function attach(binding: Binding, ticket: Ticket, consumed: boolean, pr: Association): Promise<Outcome> {
    const committed = await transaction('settle', async client => {
      const result = await client.query(`UPDATE ${table} SET pr_id=$7, pr_number=$8 WHERE ${pending}`,
        [...scoped(binding, ticket, consumed), pr.id, pr.number]);
      return result.rowCount === 1;
    });
    return committed ? settled(pr) : blocked();
  }

  async function recover(input: Binding, original: Ticket): Promise<Outcome> {
    if (!validBinding(input) || !validTicket(original)) return blocked();
    const binding = Object.freeze({ ...input });
    const ticket = Object.freeze({ ...original });
    const consumed = await transaction('consume', async client => {
      const result = await client.query(`UPDATE ${table} SET consumed=true WHERE ${pending}`,
        scoped(binding, ticket, false));
      return result.rowCount === 1;
    });
    if (!consumed) return blocked();
    try { probes.afterCommit?.('consume'); } catch { return blocked(); }
    const pr = await exchange(standIn, 'lookup', binding, ticket);
    return pr ? attach(binding, ticket, true, pr) : blocked();
  }

  return {
    install,
    open,
    readback,
    recover,
  };
}
