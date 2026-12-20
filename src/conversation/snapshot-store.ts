import pg from 'pg';
import type { Message, Snapshot } from './index.ts';

type State = Pick<Snapshot, 'messages' | 'pending' | 'error'>;
export type DatabaseSettings = { port: number; database: string; user: string; password: string };
const failure = () => new Error('Private transcript storage unavailable');
const table = 'public.c4_transcript';
const digestPattern = /^[0-9a-f]{64}$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function validTranscriptText(value: string) {
  return !!value.trim() && value.isWellFormed() && !value.includes('\0');
}

function validMessage(value: unknown): value is Message {
  return record(value) && Object.keys(value).length === 2 &&
    (value.role === 'user' || value.role === 'assistant') &&
    typeof value.text === 'string' && validTranscriptText(value.text);
}

export function validState(value: unknown): value is State {
  if (!record(value) || Object.keys(value).length !== 3 || !Array.isArray(value.messages) ||
      typeof value.pending !== 'boolean' || !value.messages.every(validMessage)) return false;
  const { messages, pending, error } = value;
  const last = messages.at(-1);
  if (messages.some((message, index) => message.role === 'assistant' && messages[index - 1]?.role !== 'user')) return false;
  if (pending) return error === null && last?.role === 'user';
  if (error === null) return !last || last.role === 'assistant';
  return last?.role === 'user' && record(error) && Object.keys(error).length === 2 &&
    typeof error.contextLost === 'boolean' &&
    (error.code === 'model_unavailable' || (error.contextLost === true &&
      (error.code === 'timeout' || error.code === 'model_failure' || error.code === 'interrupted')));
}

export async function acquireWriter(settings: DatabaseSettings, resolving = false) {
  const client = new pg.Client({
    ...settings, host: '127.0.0.1', ssl: false, application_name: 'c4-transcript-writer',
    options: '-c search_path=pg_catalog -c synchronous_commit=on -c client_encoding=UTF8',
    keepAlive: true, keepAliveInitialDelayMillis: 1_000,
    connectionTimeoutMillis: 3_000, query_timeout: 3_000, statement_timeout: 2_500,
  });
  let lost = false;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= client.end().catch(() => {});
  const listeners = new Set<() => void>();
  const lose = () => {
    if (lost || closing) return;
    lost = true;
    for (const listener of listeners) listener();
    void close();
  };
  client.on('error', lose);
  client.on('end', lose);
  try {
    await client.connect();
    // PostgreSQL advisory locks are database-local. Both entry points use this
    // same key on the very connection that reads and writes durable state.
    if (resolving) await client.query('SELECT pg_advisory_lock(961610034, 1)');
    else if ((await client.query<{ owned: boolean }>('SELECT pg_try_advisory_lock(961610034, 1) AS owned')).rows[0]?.owned !== true) {
      throw failure();
    }
  } catch {
    await close();
    throw failure();
  }
  const query = async <T extends Record<string, unknown>>(text: string, values?: unknown[]) => {
    if (lost || closing) throw failure();
    return client.query<T>(text, values);
  };
  return { close, lose, query, onLoss(listener: () => void) {
    listeners.add(listener);
    if (lost) listener();
  } };
}

export type Writer = Awaited<ReturnType<typeof acquireWriter>>;

async function read(writer: Writer) {
  const presence = await writer.query<{ relkind: unknown; relpersistence: unknown }>(
    "SELECT relkind, relpersistence FROM pg_class WHERE oid = to_regclass('public.c4_transcript')");
  if (presence.rowCount === 0) return undefined;
  if (presence.rows[0]?.relkind !== 'r' || presence.rows[0].relpersistence !== 'p') throw failure();
  const result = await writer.query<{ singleton: unknown; version: unknown; payload: unknown; source_digest: unknown }>(
    `SELECT singleton, version, payload, source_digest FROM ${table} LIMIT 2`);
  const row = result.rows[0];
  if (result.rows.length !== 1 || row.singleton !== true || row.version !== 1 || !validState(row.payload) ||
      !(row.source_digest === null || (typeof row.source_digest === 'string' && digestPattern.test(row.source_digest)))) {
    throw failure();
  }
  return { state: row.payload, digest: row.source_digest };
}

async function initialize(writer: Writer, state: State, digest: string | null) {
  await writer.query('BEGIN');
  await writer.query(`CREATE TABLE ${table} (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL, payload jsonb NOT NULL, source_digest text)`);
  await writer.query(`INSERT INTO ${table} VALUES (true, 1, $1::jsonb, $2)`, [JSON.stringify(state), digest]);
}

export async function openSnapshotStore(settings: DatabaseSettings) {
  const writer = await acquireWriter(settings);
  try {
    const existing = await read(writer);
    const initial = existing?.state ?? { messages: [], pending: false, error: null };
    if (!existing) {
      await initialize(writer, initial, null);
      await writer.query('COMMIT');
    }
    // Errors on an idle socket usually arrive immediately; probe as well to
    // fail closed if the transport disappears without sending FIN/RST.
    let probing = false;
    const heartbeat = setInterval(async () => {
      if (probing) return;
      probing = true;
      try { await writer.query('SELECT 1'); }
      catch { writer.lose(); }
      finally { probing = false; }
    }, 1_000).unref();
    writer.onLoss(() => clearInterval(heartbeat));
    return {
      initial, onLoss: writer.onLoss,
      async save(state: State) {
        try {
          if (!validState(state)) throw failure();
          const result = await writer.query(`UPDATE ${table} SET payload = $1::jsonb WHERE singleton AND version = 1`,
            [JSON.stringify(state)]);
          if (result.rowCount !== 1) throw failure();
        } catch {
          writer.lose();
          throw failure();
        }
      },
      async close() {
        clearInterval(heartbeat);
        await writer.close();
      },
    };
  } catch {
    await writer.close();
    throw failure();
  }
}

// The importer calls this inside its transaction, under the legacy writer key.
export async function readLegacySnapshot(writer: Writer) {
  const source = await read(writer);
  if (!source) throw failure();
  // A single valid-looking row is not evidence of the released v0.3 schema.
  const schema = await writer.query<{ columns: string[]; constraints: string[] }>(`SELECT
    ARRAY(SELECT attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull::text
          FROM pg_attribute WHERE attrelid = '${table}'::regclass AND attnum > 0 AND NOT attisdropped
          ORDER BY attnum) AS columns,
    ARRAY(SELECT CASE WHEN convalidated THEN pg_get_constraintdef(oid) ELSE 'unvalidated' END
          FROM pg_constraint WHERE conrelid = '${table}'::regclass ORDER BY contype, conname) AS constraints`);
  const shape = schema.rows[0];
  if (shape?.columns.join('|') !== 'singleton:boolean:true|version:integer:true|payload:jsonb:true|source_digest:text:false' ||
      shape.constraints.join('|') !== 'CHECK (singleton)|PRIMARY KEY (singleton)') {
    throw failure();
  }
  return source;
}
