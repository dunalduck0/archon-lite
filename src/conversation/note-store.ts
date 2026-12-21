import { createHash } from 'node:crypto';
import { validTranscriptText, type Writer } from './snapshot-store.ts';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const secret = /(?:github_pat_[a-z0-9_]{20,}|gh[pousr]_[a-z0-9]{20,}|sk-(?:[a-z0-9_-]{20,})|AKIA[A-Z0-9]{16}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/i;
function containsSecret(value: string) {
  if (secret.test(value)) return true;
  // Scan each scheme run once; long plain text must not cause quadratic rescans.
  for (const [, scheme, credentials] of value.matchAll(/(?<![a-z0-9+.-])([a-z0-9+.-]*):\/\/([^/\s@]*)@/gi)) {
    const colon = credentials.indexOf(':', 1);
    if (colon !== -1 && colon < credentials.length - 1 && /[a-z]/i.test(scheme)) return true;
  }
  return false;
}
const pageSize = 20;
const noteLimit = 1_000;
const revisionLimit = 50;

export const noteActions = ['create', 'edit', 'list', 'read', 'history'] as const;
export type NoteAction = typeof noteActions[number];
export type NoteFailure = 'invalid_request' | 'note_text_refused' | 'unauthorized' | 'forbidden' |
  'not_found' | 'note_conflict' | 'note_limit' | 'revision_limit';
type Text = { title: string; body: string };
type Version = Text & { revision: number; actor: string; savedAt: string };
type Note = Version & { id: number; creator: string; canEdit: boolean };
type Page<T> = { items: T[]; next: number | null };
type Result = NoteFailure | Note | Version & { id: number } | Page<Note | Version>;
type Operation =
  | ({ action: 'create'; requestId: string } & Text)
  | ({ action: 'edit'; id: number; prior: number } & Text)
  | { action: 'read'; id: number }
  | { action: 'history'; id: number; before: number | null }
  | { action: 'list'; before: number | null; creator: string | null; query: string | null };

export const hasSecret = ({ title, body }: Text) => containsSecret(title) || containsSecret(body);
const bounded = (value: string, min: number, max: number) => {
  if (!validTranscriptText(value)) return false;
  const length = Array.from(value).length;
  return length >= min && length <= max;
};
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;

function parse(action: NoteAction, body: Record<string, unknown>): Operation | NoteFailure {
  const { id, before = null, creator = null, query = null, prior, requestId } = body;
  const keys = (...allowed: string[]) => Object.keys(body).every(key => allowed.includes(key));
  if (action === 'list') {
    if (!keys('creator', 'query', 'before') || (before !== null && !integer(before)) ||
        (creator !== null && creator !== 'alice' && creator !== 'bob') ||
        (query !== null && typeof query !== 'string')) return 'invalid_request';
    if (query !== null && containsSecret(query)) return 'note_text_refused';
    const text = query?.trim() ?? null;
    if (text !== null && !bounded(text, 1, 120)) return 'invalid_request';
    return { action, before, creator, query: text };
  }
  if (action === 'read') return keys('id') && integer(id) ? { action, id } : 'invalid_request';
  if (action === 'history') {
    return keys('id', 'before') && integer(id) && (before === null || integer(before))
      ? { action, id, before } : 'invalid_request';
  }
  if (typeof body.title !== 'string' || typeof body.body !== 'string') return 'invalid_request';
  const text = { title: body.title.trim(), body: body.body.trim() };
  if (hasSecret(text)) return 'note_text_refused';
  if (!bounded(text.title, 5, 120) || !bounded(text.body, 1, 4096)) return 'invalid_request';
  if (action === 'create') return keys('requestId', 'title', 'body') && typeof requestId === 'string' && uuid.test(requestId)
    ? { action, requestId, ...text } : 'invalid_request';
  return keys('id', 'prior', 'title', 'body') && integer(id) && integer(prior) && prior <= revisionLimit
    ? { action, id, prior, ...text } : 'invalid_request';
}

export async function installNotes(writer: Writer, origin: 'init' | 'upgrade', token: string) {
  await writer.query(`ALTER TABLE public.c4_workspace DROP CONSTRAINT c4_workspace_version_check;
    UPDATE public.c4_workspace SET version = 3 WHERE id = 1;
    ALTER TABLE public.c4_workspace ADD CONSTRAINT c4_workspace_version_check CHECK (version = 3);
    CREATE TABLE public.c4_notes_upgrade (
      workspace_id integer PRIMARY KEY REFERENCES public.c4_workspace(id) CHECK (workspace_id = 1),
      origin text NOT NULL CHECK (origin IN ('init', 'upgrade')),
      token uuid NOT NULL
    )`);
  await createNoteTables(writer, 'public');
  await writer.query('INSERT INTO public.c4_notes_upgrade (workspace_id, origin, token) VALUES (1, $1, $2)', [origin, token]);
}

const memorySchema = 'c4_oauth_memory';
const memoryNote = `${memorySchema}.c4_note`;
const memoryRevision = `${memorySchema}.c4_note_revision`;

async function createNoteTables(writer: Writer, schema: 'public' | typeof memorySchema) {
  await writer.query(`CREATE TABLE ${schema}.c4_note (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK (id > 0),
      workspace_id integer NOT NULL CHECK (workspace_id = 1),
      creator text NOT NULL,
      request_id uuid NOT NULL CHECK (request_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
      revision integer NOT NULL CHECK (revision BETWEEN 1 AND 50),
      UNIQUE (id, creator),
      UNIQUE (workspace_id, creator, request_id),
      FOREIGN KEY (workspace_id, creator) REFERENCES public.c4_membership(workspace_id, actor)
    );
    CREATE TABLE ${schema}.c4_note_revision (
      note_id integer NOT NULL,
      revision integer NOT NULL CHECK (revision BETWEEN 1 AND 50),
      actor text NOT NULL,
      saved_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(saved_at)),
      title text NOT NULL CHECK (char_length(title) BETWEEN 5 AND 120),
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4096),
      PRIMARY KEY (note_id, revision),
      FOREIGN KEY (note_id, actor) REFERENCES ${schema}.c4_note(id, creator)
    );
    ALTER TABLE ${schema}.c4_note ADD FOREIGN KEY (id, revision)
      REFERENCES ${schema}.c4_note_revision(note_id, revision) DEFERRABLE INITIALLY DEFERRED`);
}

type Connection = Pick<Writer, 'query'>;
const unavailable = () => new Error('Private OAuth Memory unavailable');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

// Stable structural descriptors, not data, role names, or database-specific OIDs.
export async function oauthMemoryCatalog(connection: Connection, schema: 'public' | typeof memorySchema | 'c4_oauth_artifacts') {
  const { rows: [state] } = await connection.query<{ shape: string; identity: string; marker: string | null }>(`SELECT
    (SELECT jsonb_agg(jsonb_build_array(c.relname, c.relkind, c.relpersistence, c.relrowsecurity,
      c.relforcerowsecurity, c.relispartition, c.reloptions, c.relacl IS NULL, c.relowner = owner.relowner,
      (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod),
        a.attnotnull, a.attisdropped, a.attidentity, a.attgenerated, a.attacl IS NULL,
        a.attcollation = t.typcollation, pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
        FROM pg_attribute a LEFT JOIN pg_type t ON t.oid = a.atttypid
        LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE a.attrelid = c.oid AND a.attnum > 0),
      (SELECT jsonb_agg(jsonb_build_array(k.conname, pg_get_constraintdef(k.oid), k.convalidated)
        ORDER BY k.conname COLLATE "C") FROM pg_constraint k WHERE k.conrelid = c.oid),
      (SELECT jsonb_build_array(pg_get_indexdef(c.oid), i.indisvalid, i.indisready, i.indislive,
        i.indimmediate) FROM pg_index i WHERE i.indexrelid = c.oid),
      (SELECT jsonb_build_array(format_type(s.seqtypid, NULL), s.seqstart, s.seqincrement, s.seqmax,
        s.seqmin, s.seqcache, s.seqcycle,
        (SELECT jsonb_agg(jsonb_build_array(d.deptype, d.refobjid::regclass::text, d.refobjsubid)
          ORDER BY d.deptype, d.refobjid, d.refobjsubid)
          FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND d.refclassid = 'pg_class'::regclass))
        FROM pg_sequence s WHERE s.seqrelid = c.oid),
      EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal),
      EXISTS (SELECT FROM pg_rewrite WHERE ev_class = c.oid),
      EXISTS (SELECT FROM pg_inherits WHERE inhparent = c.oid OR inhrelid = c.oid)
    ) ORDER BY c.relname COLLATE "C")::text FROM pg_class c WHERE c.relnamespace = n.oid) AS shape,
    n.oid::text || ':' || owner.oid::text || ':' ||
      (SELECT string_agg(oid::text, ':' ORDER BY relname COLLATE "C") FROM pg_class WHERE relnamespace = n.oid) AS identity,
    obj_description(n.oid, 'pg_namespace') AS marker
    FROM pg_namespace n JOIN pg_class owner ON owner.oid = to_regclass('public.c4_oauth_provision')
    WHERE n.nspname = $1 AND ($1 = 'public' OR (n.nspacl IS NULL AND n.nspowner = owner.relowner))
      AND current_setting('server_encoding') = 'UTF8'
      AND NOT EXISTS (SELECT FROM pg_event_trigger)
      AND ($1 <> 'c4_oauth_artifacts' OR NOT EXISTS (
        SELECT FROM pg_depend d
        WHERE d.refclassid = 'pg_namespace'::regclass AND d.refobjid = n.oid
          AND d.classid NOT IN ('pg_class'::regclass, 'pg_constraint'::regclass))
        AND NOT EXISTS (SELECT FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = n.oid))`,
    [schema]);
  if (!state?.shape || !/^[0-9:]+$/.test(state.identity)) throw unavailable();
  return { fingerprint: hash(state.shape), marker: state.marker, identity: state.identity };
}

const memoryFingerprints = {
  1: '864e32783ae7849a2a35655ec453c543877301656744d32d979460bb4896ad9c',
  2: 'dcfbe0fe73998e6d64c32e9b40a1f0c61885e47cda0c374ee2ffd692f032e36c',
};

function memoryMarker(identity: string, fingerprint: string, version: 1 | 2) {
  return `OAuth Workspace Memory v${version} ${hash(`${identity}:${fingerprint}`)}`;
}

export async function installOAuthMemory(writer: Writer) {
  await writer.query(`CREATE SCHEMA ${memorySchema}`);
  await createNoteTables(writer, memorySchema);
  const { identity, fingerprint } = await oauthMemoryCatalog(writer, memorySchema);
  await writer.query(`COMMENT ON SCHEMA ${memorySchema} IS '${memoryMarker(identity, fingerprint, 1)}'`);
  await requireOAuthMemory(writer, 1);
  const { rows } = await writer.query<{ empty: boolean }>(`SELECT
    NOT EXISTS (SELECT FROM ${memoryNote}) AND NOT EXISTS (SELECT FROM ${memoryRevision}) AND
    (SELECT last_value = 1 AND NOT is_called FROM ${memorySchema}.c4_note_id_seq) AS empty`);
  if (rows[0]?.empty !== true) throw unavailable();
}

export async function upgradeOAuthMemory(writer: Writer) {
  await writer.query(`LOCK TABLE ONLY ${memoryNote}, ONLY ${memoryRevision} IN ACCESS EXCLUSIVE MODE`);
  await requireOAuthMemory(writer, 1);
  await writer.query(`ALTER TABLE ${memoryRevision} ADD COLUMN request_id uuid,
    ADD CONSTRAINT c4_note_revision_request_v4 CHECK (request_id::text ~ '${uuid.source}'),
    ADD CONSTRAINT c4_note_revision_author_request UNIQUE (actor, request_id)`);
  const { identity, fingerprint } = await oauthMemoryCatalog(writer, memorySchema);
  await writer.query(`COMMENT ON SCHEMA ${memorySchema} IS '${memoryMarker(identity, fingerprint, 2)}'`);
  await requireOAuthMemory(writer, 2);
}

export async function requireOAuthMemory(connection: Connection, required?: 1 | 2) {
  const { identity, marker, fingerprint } = await oauthMemoryCatalog(connection, memorySchema);
  const version = fingerprint === memoryFingerprints[1] ? 1 : fingerprint === memoryFingerprints[2] ? 2 : undefined;
  if (!version || (required && required !== version) || marker !== memoryMarker(identity, fingerprint, version))
    throw unavailable();
  return version;
}

export type MemoryAction =
  | { kind: 'list'; before: number | null; creator: string | null; author?: 'all' | 'me'; text?: string }
  | { kind: 'detail'; id: number }
  | { kind: 'history'; id: number; before: number | null };
export type MemorySave = Text & { requestId: string } & (
  { kind: 'create' } | { kind: 'revise'; id: number; prior: number }
);
export type MemoryReconcile = { kind: 'reconcile'; attempt: MemorySave };
type MemoryInput = MemoryAction | MemorySave | MemoryReconcile;
export const isMemoryKind = (kind: string): kind is MemoryInput['kind'] =>
  ['list', 'detail', 'history', 'create', 'revise', 'reconcile'].includes(kind);
export const maxMemoryEnvelope = 32 * 1024;
export const maxMemoryListEnvelope = 2 * 1024;

const canonicalActor = (value: unknown): value is string =>
  typeof value === 'string' && /^github-[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value.slice(7)));

const jsonSpace = String.raw`[ \t\r\n]*`;
const jsonString = String.raw`"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"`;
const savePair = String.raw`"(operation|requestId|id|prior|title|body)"${jsonSpace}:${jsonSpace}(${jsonString}|[1-9]\d{0,9})`;
const saveEnvelope = new RegExp(`^${jsonSpace}\\{${jsonSpace}${savePair}(?:${jsonSpace},${jsonSpace}${savePair}){0,5}${jsonSpace}\\}${jsonSpace}$`);
const listPair = String.raw`"(author|creator|text|before)"${jsonSpace}:${jsonSpace}(${jsonString}|null|[1-9]\d{0,9})`;
const listEnvelope = new RegExp(`^${jsonSpace}\\{${jsonSpace}(?:${listPair}(?:${jsonSpace},${jsonSpace}${listPair}){0,3})?${jsonSpace}\\}${jsonSpace}$`);
const safeMemoryText = (text: Text) =>
  Buffer.byteLength(text.title) <= 480 && Buffer.byteLength(text.body) <= 16_384 &&
  bounded(text.title, 5, 120) && bounded(text.body, 1, 4096) && !hasSecret(text);

function decodeMemorySave(kind: 'create' | 'revise' | 'reconcile', bytes: Buffer): MemorySave | MemoryReconcile | undefined {
  if (bytes.length > maxMemoryEnvelope) return;
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!saveEnvelope.test(raw)) return;
    const fields = new Map<string, unknown>();
    for (const [, key, token] of raw.matchAll(new RegExp(savePair, 'g'))) {
      if (fields.has(key)) return;
      fields.set(key, JSON.parse(token));
    }
    const operation = kind === 'reconcile' ? fields.get('operation') : kind;
    const title = fields.get('title'), body = fields.get('body'), requestId = fields.get('requestId');
    if (typeof title !== 'string' || typeof body !== 'string' || typeof requestId !== 'string' ||
        !uuid.test(requestId) || !safeMemoryText({ title, body })) return;
    const count = fields.size - (kind === 'reconcile' ? 1 : 0);
    const id = fields.get('id'), prior = fields.get('prior');
    let attempt: MemorySave;
    if (operation === 'create' && count === 3) attempt = { kind: operation, requestId, title, body };
    else if (operation === 'revise' && count === 5 && integer(id) && integer(prior) && prior <= revisionLimit)
      attempt = { kind: operation, requestId, title, body, id, prior };
    else return;
    return kind === 'reconcile' ? { kind, attempt } : attempt;
  } catch {
    // Neither malformed bytes nor parser messages cross the Memory boundary.
  }
}

export function decodeMemoryInput(kind: MemoryInput['kind'], body: Buffer): MemoryInput | undefined {
  if (kind === 'create' || kind === 'revise' || kind === 'reconcile') return decodeMemorySave(kind, body);
  if (kind === 'list') {
    if (body.length > maxMemoryListEnvelope) return;
    try {
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
      if (!listEnvelope.test(raw)) return;
      const pairs = [...raw.matchAll(new RegExp(listPair, 'g'))];
      const fields = new Map(pairs.map(([, key, token]) => [key, token]));
      if (fields.size !== pairs.length || (fields.has('author') && fields.has('creator'))) return;
      const authorToken = fields.get('author');
      const author = authorToken === '"all"' ? 'all' : authorToken === '"me"' ? 'me' : undefined;
      if (authorToken !== undefined && author === undefined) return;
      const creatorToken = fields.get('creator') ?? 'null';
      const creator = creatorToken === 'null' ? null : /^"github-[1-9]\d{0,15}"$/.test(creatorToken)
        ? creatorToken.slice(1, -1) : undefined;
      if (creator !== null && !canonicalActor(creator)) return;
      const beforeToken = fields.get('before') ?? 'null';
      const before = beforeToken === 'null' ? null : JSON.parse(beforeToken) as unknown;
      if (before !== null && !integer(before)) return;
      const textToken = fields.get('text');
      const text: unknown = textToken === undefined ? undefined : JSON.parse(textToken);
      if (text !== undefined && (typeof text !== 'string' || Buffer.byteLength(text) > 256 ||
          !bounded(text, 1, 64) || hasSecret({ title: text, body: '' }))) return;
      return { kind, before, creator, author, text };
    } catch {
      return;
    }
  }
  // Exact flat JSON subset: no duplicate keys, selectors, escapes or coercion.
  const pair = String.raw`"(id|before|creator)"[ \t\r\n]*:[ \t\r\n]*(null|[1-9]\d{0,9}|"github-[1-9]\d{0,15}")`;
  const text = body.toString('utf8');
  const space = String.raw`[ \t\r\n]*`;
  if (!new RegExp(`^${space}\\{${space}(?:${pair}(?:${space},${space}${pair})*)?${space}\\}${space}$`).test(text)) return;
  const pairs = [...text.matchAll(new RegExp(pair, 'g'))];
  if (new Set(pairs.map(match => match[1])).size !== pairs.length) return;
  const raw = (key: string) => pairs.find(match => match[1] === key)?.[2];
  const before = raw('before') == null || raw('before') === 'null' ? null : Number(raw('before'));
  if (before !== null && !integer(before)) return;
  const id = Number(raw('id'));
  if (!integer(id) || raw('creator') !== undefined) return;
  if (kind === 'history') return { kind, id, before };
  if (raw('before') === undefined) return { kind, id };
}

const memoryField = (field: 'title' | 'body', bytes: number) =>
  `CASE WHEN octet_length(r.${field}) <= ${bytes} THEN r.${field} END AS ${field}`;
const memoryFields = `n.id, CASE WHEN octet_length(n.creator) <= 23 THEN n.creator END AS creator,
  r.revision, CASE WHEN octet_length(r.actor) <= 23 THEN r.actor END AS actor,
  CASE WHEN r.saved_at >= '0001-01-01 UTC'::timestamptz AND r.saved_at < '10000-01-01 UTC'::timestamptz
  THEN to_char(r.saved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS "savedAt",
  ${memoryField('title', 480)}, ${memoryField('body', 16384)}`;

function memoryItem(row: Record<string, unknown>) {
  const { id, creator, revision, actor, savedAt, title, body } = row;
  if (!integer(id) || !canonicalActor(creator) || actor !== creator ||
      !integer(revision) || revision > revisionLimit ||
      typeof savedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(savedAt) ||
      !Number.isFinite(Date.parse(savedAt)) ||
      typeof title !== 'string' || typeof body !== 'string' || !safeMemoryText({ title, body })) throw unavailable();
  return { id, creator, revision, actor: creator, savedAt, title, body };
}

export async function readOAuthMemory(connection: Connection, operation: MemoryAction, actor: string,
    withinDeadline: () => void = () => {}) {
  // Hold the relations for the snapshot; reject incompatible storage before selecting note fields.
  await connection.query(`LOCK TABLE ONLY ${memoryNote}, ONLY ${memoryRevision} IN ACCESS SHARE MODE`);
  const version = await requireOAuthMemory(connection);
  const heads = `SELECT ${memoryFields} FROM ${memoryNote} n LEFT JOIN ${memoryRevision} r
    ON (r.note_id, r.revision) = (n.id, n.revision) WHERE n.workspace_id = 1`;
  if (operation.kind === 'detail') {
    const { rows: [note] } = await connection.query(`${heads} AND n.id = $1`, [operation.id]);
    if (!note) return null;
    const checked = memoryItem(note);
    return { note: version === 2 ? { ...checked, canEdit: checked.creator === actor } : checked };
  }
  let rows: Record<string, unknown>[];
  if (operation.kind === 'list') {
    ({ rows } = await connection.query(`${heads} ORDER BY n.id DESC LIMIT ${noteLimit + 1}`));
    if (rows.length > noteLimit) throw unavailable();
    const checked = rows.map(row => {
      withinDeadline();
      return memoryItem(row);
    });
    const creator = operation.author === 'me' ? actor : operation.creator;
    const items = [];
    for (const item of checked) {
      withinDeadline();
      if ((creator !== null && creator !== item.creator) ||
          (operation.before !== null && item.id >= operation.before) ||
          (operation.text !== undefined && !item.title.includes(operation.text) && !item.body.includes(operation.text))) continue;
      if (items.length === pageSize) return { items, next: items[pageSize - 1].id };
      items.push(item);
    }
    return { items, next: null };
  } else {
    if (!(await connection.query(`SELECT 1 FROM ${memoryNote} WHERE workspace_id = 1 AND id = $1`,
      [operation.id])).rowCount) return null;
    ({ rows } = await connection.query(`SELECT ${memoryFields} FROM ${memoryNote} n
      JOIN ${memoryRevision} r ON r.note_id = n.id WHERE n.workspace_id = 1 AND n.id = $1
      AND ($2::int IS NULL OR r.revision < $2) ORDER BY r.revision DESC LIMIT ${pageSize + 1}`,
    [operation.id, operation.before]));
  }
  const checked = rows.map(memoryItem);
  const tail = checked[pageSize - 1];
  return { items: checked.slice(0, pageSize), next: checked.length > pageSize ? tail.revision : null };
}

type MemoryReceipt = { id: number; revision: number };
type SaveResult = MemoryReceipt | 'conflict' | 'note_limit' | 'revision_limit' | 'missing';

async function verifyMemoryDiagnostics(connection: Connection) {
  const expected = {
    log_destination: 'stderr', log_statement: 'none', log_min_error_statement: 'panic', log_error_verbosity: 'terse',
    log_parameter_max_length: '0', log_parameter_max_length_on_error: '0',
    log_duration: 'off', log_min_duration_statement: '-1', log_min_duration_sample: '-1', log_transaction_sample_rate: '0',
    debug_print_parse: 'off', debug_print_rewritten: 'off', debug_print_plan: 'off',
    log_statement_stats: 'off', log_parser_stats: 'off', log_planner_stats: 'off', log_executor_stats: 'off',
    shared_preload_libraries: '', session_preload_libraries: '', local_preload_libraries: '',
  };
  const entries = Object.entries(expected);
  const { rows } = await connection.query<{ name: string; setting: string }>(
    'SELECT name, setting FROM pg_settings WHERE name = ANY($1::text[])', [entries.map(([key]) => key)]);
  const actual = new Map(rows.map(({ name, setting }) => [name, setting]));
  if (!entries.every(([name, value]) => actual.get(name) === value)) throw unavailable();
}

export async function saveOAuthMemory(connection: Connection, actor: string, operation: MemorySave,
  current: () => boolean): Promise<SaveResult | undefined> {
  // Serialize with the offline upgrade and hold both exact relations through commit.
  await connection.query(`LOCK TABLE ONLY ${memoryNote}, ONLY ${memoryRevision} IN ROW EXCLUSIVE MODE`);
  await requireOAuthMemory(connection, 2);
  const { requestId, title, body } = operation;
  const duplicate = await connection.query<{ present: boolean }>(`SELECT
    EXISTS (SELECT FROM ${memoryNote} WHERE workspace_id = 1 AND creator = $1 AND request_id = $2) OR
    EXISTS (SELECT FROM ${memoryRevision} WHERE actor = $1 AND request_id = $2) AS present`, [actor, requestId]);
  if (duplicate.rows[0]?.present !== false) return 'conflict';
  await verifyMemoryDiagnostics(connection);
  if (!current()) return;
  let id: number, revision: number;
  if (operation.kind === 'create') {
    const { rows: [note] } = await connection.query<{ id: number }>(`INSERT INTO ${memoryNote}
      (workspace_id, creator, request_id, revision) SELECT 1, $1, $2, 1
      WHERE (SELECT count(*) FROM ${memoryNote} WHERE workspace_id = 1) < ${noteLimit} RETURNING id`, [actor, requestId]);
    if (!note) return 'note_limit';
    id = note.id;
    revision = 1;
  } else {
    const { rows: [note] } = await connection.query<{ id: number; revision: number }>(`SELECT id, revision FROM ${memoryNote}
      WHERE workspace_id = 1 AND id = $1 AND creator = $2 FOR UPDATE`, [operation.id, actor]);
    if (!note) return 'missing';
    if (note.revision !== operation.prior) return 'conflict';
    if (note.revision >= revisionLimit) return 'revision_limit';
    id = note.id;
    revision = note.revision + 1;
  }
  // Once Create changed the transaction, lost authority must roll back, not commit a no-op.
  if (!current()) return;
  const inserted = await connection.query(`INSERT INTO ${memoryRevision}
    (note_id, revision, actor, title, body, request_id) VALUES ($1,$2,$3,$4,$5,$6)`,
  [id, revision, actor, title, body, operation.kind === 'revise' ? requestId : null]);
  if (inserted.rowCount !== 1) throw unavailable();
  if (revision !== 1 && (await connection.query(`UPDATE ${memoryNote} SET revision = $2
    WHERE workspace_id = 1 AND id = $1 AND creator = $3 AND revision = $4`,
  [id, revision, actor, revision - 1])).rowCount !== 1) throw unavailable();
  return { id, revision };
}

export async function reconcileOAuthMemory(connection: Connection, actor: string, { attempt }: MemoryReconcile) {
  await connection.query(`LOCK TABLE ONLY ${memoryNote}, ONLY ${memoryRevision} IN ACCESS SHARE MODE`);
  await requireOAuthMemory(connection, 2);
  const filter = attempt.kind === 'create' ? 'r.revision = 1 AND n.request_id = $2' : 'r.request_id = $2 AND r.revision > 1';
  const { rows: [row] } = await connection.query(`SELECT ${memoryFields} FROM ${memoryNote} n
    JOIN ${memoryRevision} r ON r.note_id = n.id AND r.actor = n.creator
    WHERE n.workspace_id = 1 AND n.creator = $1 AND ${filter}`, [actor, attempt.requestId]);
  if (!row) return 'not_confirmed';
  const { id, revision, title, body } = memoryItem(row);
  if (title !== attempt.title || body !== attempt.body ||
      (attempt.kind === 'revise' && (id !== attempt.id || revision - 1 !== attempt.prior))) return 'mismatch';
  return { id, revision };
}

export async function notesMarker(writer: Writer) {
  const { rows: [state] } = await writer.query<{ origin: 'init' | 'upgrade'; token: string; valid: boolean }>(`SELECT origin, token,
    (SELECT count(*) FROM public.c4_note) <= 1000
    AND NOT EXISTS (SELECT FROM public.c4_note n LEFT JOIN public.c4_note_revision r ON r.note_id = n.id
      GROUP BY n.id HAVING count(r.revision) <> n.revision OR max(r.revision) <> n.revision) AS valid
    FROM public.c4_notes_upgrade WHERE workspace_id = 1`);
  return state?.valid ? { origin: state.origin, token: state.token } : undefined;
}

type Guard = { allowed: () => boolean; denied: Result };
type Run = (action: () => Promise<Result>, guard: Guard) => Promise<Result>;

export function workspaceNotes(writer: Writer, run: Run) {
  const projection = `r.revision, r.actor, r.saved_at::text AS "savedAt", r.title, r.body`;
  const current = `SELECT n.id, n.creator, n.creator = $1 AS "canEdit", ${projection}
    FROM public.c4_note n JOIN public.c4_note_revision r ON (r.note_id, r.revision) = (n.id, n.revision)
    WHERE n.workspace_id = 1`;
  const version = (id: number, revision: number, actor: string, text: Text) => writer.query<Version>(`
    INSERT INTO public.c4_note_revision (note_id, revision, actor, title, body) VALUES ($1, $2, $3, $4, $5)
    RETURNING revision, actor, saved_at::text AS "savedAt", title, body`, [id, revision, actor, text.title, text.body]);
  const get = async (actor: string, id: number) =>
    (await writer.query<Note>(`${current} AND n.id = $2`, [actor, id])).rows[0];
  function page<T extends Version>(rows: T[], cursor: (item: T) => number): Page<T> | NoteFailure {
    const items = rows.slice(0, pageSize);
    if (items.some(hasSecret)) return 'note_text_refused';
    return { items, next: rows.length > pageSize ? cursor(items[pageSize - 1]) : null };
  }
  return {
    execute(actor: string, action: NoteAction, body: Record<string, unknown>, allowed: () => boolean): Promise<Result> {
      return run(async () => {
        if (!(await writer.query(`SELECT 1 FROM public.c4_membership WHERE workspace_id = 1 AND actor = $1 FOR SHARE`,
          [actor])).rowCount) return 'forbidden';
        const op = parse(action, body);
        if (typeof op === 'string') return op;
        if (op.action === 'list') {
          const { rows } = await writer.query<Note>(`${current} AND ($2::text IS NULL OR n.creator = $2)
            AND ($3::int IS NULL OR n.id < $3)
            AND ($4::text IS NULL OR strpos(r.title COLLATE "C", $4) > 0 OR strpos(r.body COLLATE "C", $4) > 0)
            ORDER BY n.id DESC LIMIT $5`, [actor, op.creator, op.before, op.query, pageSize + 1]);
          return page(rows, item => item.id);
        }
        if (op.action === 'create') {
          const original = (await writer.query<Version & { id: number }>(`SELECT n.id, ${projection}
            FROM public.c4_note n JOIN public.c4_note_revision r ON r.note_id = n.id AND r.revision = 1
            WHERE n.workspace_id = 1 AND n.creator = $1 AND n.request_id = $2`, [actor, op.requestId])).rows[0];
          if (original) {
            if (hasSecret(original)) return 'note_text_refused';
            return original.title === op.title && original.body === op.body ? original : 'note_conflict';
          }
          const note = (await writer.query<{ id: number }>(`INSERT INTO public.c4_note (workspace_id, creator, request_id, revision)
            SELECT 1, $1, $2, 1 WHERE (SELECT count(*) FROM public.c4_note WHERE workspace_id = 1) < $3 RETURNING id`,
          [actor, op.requestId, noteLimit])).rows[0];
          return note ? { id: note.id, ...(await version(note.id, 1, actor, op)).rows[0] } : 'note_limit';
        }
        const note = await get(actor, op.id);
        if (!note) return 'not_found';
        if (op.action === 'read') return hasSecret(note) ? 'note_text_refused' : note;
        if (op.action === 'history') {
          const { rows } = await writer.query<Version>(`SELECT ${projection} FROM public.c4_note_revision r
            WHERE r.note_id = $1 AND ($2::int IS NULL OR r.revision < $2)
            ORDER BY r.revision DESC LIMIT $3`, [op.id, op.before, pageSize + 1]);
          return page(rows, item => item.revision);
        }
        if (!note.canEdit) return 'forbidden';
        if (op.prior !== note.revision) return 'note_conflict';
        if (note.revision >= revisionLimit) return 'revision_limit';
        const updated = await writer.query(`UPDATE public.c4_note SET revision = revision + 1
          WHERE workspace_id = 1 AND id = $1 AND creator = $2 AND revision = $3`, [op.id, actor, op.prior]);
        if (updated.rowCount !== 1) return 'note_conflict';
        return { id: op.id, ...(await version(op.id, op.prior + 1, actor, op)).rows[0] };
      }, { allowed, denied: 'unauthorized' });
    },
  };
}
