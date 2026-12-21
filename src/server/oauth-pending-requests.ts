import { hasSecret, uuid } from '../conversation/note-store.ts';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import type { Writer } from '../conversation/snapshot-store.ts';
import { dispatchInstalled, dispatchRows, requireDispatchDiagnostics } from './oauth-pending-install.ts';

const table = 'public.c4_oauth_pending';
const unavailable = () => new Error('Private OAuth pending storage unavailable');
const listLimit = 20;
export const maxPendingEnvelope = 4096;
type Input = { requestId: string; content: string };
type ControlKind = 'stop' | 'resume' | 'status';
type ControlAction = { kind: 'stop' | 'resume'; requestId: string; version: string } |
  { kind: 'status'; requestId: string };
export type PendingAction = { kind: 'list' } | { kind: 'submit' | 'lookup'; input: Input } | ControlAction;
type Binding = { repositoryId: number; repository: string };
export type PendingBinding = (accountId: number) => Binding | undefined;
type Grants = Pick<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'sessionTransaction'>;
type Authority = Parameters<Grants['sessionTransaction']>[0];
type State = 'pending' | 'stopped' | 'claimed' | 'send_unconfirmed' | 'complete' | 'ambiguous' | 'refused' | 'blocked';
type Status = { status: State; version?: string };
type Pending = { author: string; content: string; status: State; requestId?: string; version?: string };
type Outcome = Pending[] | Status | State | 'missing' | 'conflict' | 'not_holder';
const validState = (state: string): state is State => state === 'pending' || state === 'stopped';
function dispatchState(state: string, phase: string | null | undefined): State {
  if (!validState(state)) throw unavailable();
  switch (phase) {
    case undefined: case null: case 'eligible': return state;
    case 'send_intent': return 'send_unconfirmed';
    case 'claimed': case 'complete': case 'ambiguous': case 'refused': case 'blocked': return phase;
    default: throw unavailable();
  }
}
const validVersion = (version: string) => /^[1-9]\d{0,18}$/.test(version) &&
  (version.length < 19 || version <= '9223372036854775807');
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function validPendingContent(content: string) {
  return content.isWellFormed() && content.length > 0 && !content.includes('\0') &&
    Buffer.byteLength(content) <= 512 && !hasSecret({ title: '', body: content });
}

// Two literal, distinct keys with JSON string values. Check the framing before
// decoding values so JSON's last-key-wins behavior never accepts an ambiguity.
const jsonString = String.raw`"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"`;
const pair = String.raw`"(requestId|content)"[ \t\r\n]*:[ \t\r\n]*(${jsonString})`;
const envelope = new RegExp(String.raw`^[ \t\r\n]*\{[ \t\r\n]*${pair}[ \t\r\n]*,[ \t\r\n]*${pair}[ \t\r\n]*\}[ \t\r\n]*$`);
export function decodePendingInput(body: Buffer): Input | undefined {
  try {
    const text = decoder.decode(body);
    const match = envelope.exec(text);
    if (!match || match[1] === match[3]) return;
    const entries = match[1] === 'requestId' ? [match[2], match[4]] : [match[4], match[2]];
    const [requestId, content] = entries.map((value): unknown => JSON.parse(value));
    if (typeof requestId === 'string' && uuid.test(requestId) && typeof content === 'string' && validPendingContent(content))
      return { requestId, content };
  } catch {
    // Nothing from refused input is written or echoed.
  }
}

const space = String.raw`[ \t\r\n]*`;
const idField = `"requestId"${space}:${space}"(${uuid.source.slice(1, -1)})"`;
const versionField = String.raw`"version"${space}:${space}"([1-9]\d{0,18})"`;
const object = (fields: string) => new RegExp(String.raw`^${space}\{${space}${fields}${space}\}${space}$`);
const statusInput = object(idField);
const mutationInput = object(`(?:${idField}${space},${space}${versionField}|${versionField}${space},${space}${idField})`);
export function decodePendingControl(body: Buffer, kind: ControlKind): ControlAction | undefined {
  try {
    const text = decoder.decode(body);
    if (kind === 'status') {
      const match = statusInput.exec(text);
      if (match) return { kind, requestId: match[1] };
    } else {
      const match = mutationInput.exec(text);
      if (!match) return;
      const requestId = match[1] ?? match[4], version = match[2] ?? match[3];
      if (validVersion(version)) return { kind, requestId, version };
    }
  } catch {
    // Nothing from refused input is written or echoed.
  }
}

export async function installOAuthPendingSchema(query: Writer['query']) {
  await query(`CREATE TABLE ${table} (
    ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL CHECK (account_id > 0 AND account_id <= 9007199254740991),
    request_id uuid NOT NULL,
    session_id text NOT NULL REFERENCES public.c4_session(id),
    repository_id bigint NOT NULL CHECK (repository_id > 0 AND repository_id <= 9007199254740991),
    repository text NOT NULL CHECK (length(repository) BETWEEN 1 AND 128),
    content text NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 512),
    state text NOT NULL CHECK (state = 'pending'),
    UNIQUE (account_id, request_id)
  ); CREATE INDEX c4_oauth_pending_session ON ${table} (session_id, ordinal DESC)`);
}

const ordinalSequence = 'public.c4_oauth_pending_ordinal_seq';

async function requirePendingInstallation(query: Writer['query'], controls: boolean) {
  const { rows } = await query<{ valid: boolean; constraints: string[] }>(`SELECT
    c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relrowsecurity AND NOT c.relispartition
    AND current_setting('server_encoding') = 'UTF8'
    AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal)
    AND NOT EXISTS (SELECT FROM pg_rewrite WHERE ev_class = c.oid)
    AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent = c.oid OR inhrelid = c.oid)
    AND (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod) ||
      CASE WHEN attnotnull THEN '!' ELSE '' END || attidentity::text, ' ' ORDER BY attnum)
      FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) =
      $1
    AND EXISTS (SELECT FROM pg_class s JOIN pg_sequence p ON p.seqrelid = s.oid
      WHERE s.oid = pg_get_serial_sequence('${table}', 'ordinal')::regclass
        AND s.oid = to_regclass('${ordinalSequence}')
        AND s.relkind = 'S' AND s.relpersistence = 'p'
        AND p.seqtypid = 'bigint'::regtype AND p.seqstart = 1 AND p.seqmin = 1
        AND p.seqincrement = 1 AND p.seqmax = 9223372036854775807 AND p.seqcache = 1 AND NOT p.seqcycle)
    AND NOT EXISTS (SELECT FROM pg_attrdef WHERE adrelid = c.oid)
    AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = c.oid AND (NOT convalidated OR condeferrable))
    AND (SELECT count(*) = 3 AND count(*) FILTER (WHERE indisunique AND indimmediate) = 2
      AND bool_and(indisvalid AND indisready AND indislive) FROM pg_index WHERE indrelid = c.oid)
    AND EXISTS (SELECT FROM pg_index WHERE indrelid = c.oid AND indisvalid AND indisready AND indislive
      AND pg_get_indexdef(indexrelid) = 'CREATE INDEX c4_oauth_pending_session ON ${table} USING btree (session_id, ordinal DESC)')
    AS valid,
    ARRAY(SELECT regexp_replace(pg_get_constraintdef(oid), '[[:space:]()]', '', 'g')
      FROM pg_constraint WHERE conrelid = c.oid AND contype <> 'n' AND convalidated AND NOT condeferrable) AS constraints
    FROM pg_class c WHERE c.oid = to_regclass('${table}')`, [
    'ordinal:bigint!a account_id:bigint! request_id:uuid! session_id:text! repository_id:bigint! repository:text! content:text! state:text!' +
      (controls ? ' version:bigint!' : ''),
  ]);
  const expected = [
    'PRIMARYKEYordinal', 'UNIQUEaccount_id,request_id', 'FOREIGNKEYsession_idREFERENCESpublic.c4_sessionid',
    "CHECKaccount_id>0ANDaccount_id<='9007199254740991'::bigint",
    "CHECKrepository_id>0ANDrepository_id<='9007199254740991'::bigint",
    'CHECKlengthrepository>=1ANDlengthrepository<=128', 'CHECKoctet_lengthcontent>=1ANDoctet_lengthcontent<=512',
    ...(controls ? ["CHECKstate='pending'::textORstate='stopped'::text", 'CHECKversion>=1'] :
      ["CHECKstate='pending'::text"]),
  ];
  if (!rows[0]?.valid || rows[0].constraints.length !== expected.length ||
      !expected.every(definition => rows[0].constraints.includes(definition))) throw unavailable();
  const sequence = await query<{ valid: boolean }>(`SELECT
    last_value >= COALESCE((SELECT max(ordinal) FROM ${table}), 0)
    AND (is_called OR last_value > COALESCE((SELECT max(ordinal) FROM ${table}), 0)) AS valid
    FROM ${ordinalSequence}`);
  if (sequence.rows[0]?.valid !== true) throw unavailable();
}

export const requireOAuthPendingSchema = (query: Writer['query']) => requirePendingInstallation(query, false);
export const requireOAuthControlsSchema = (query: Writer['query']) => requirePendingInstallation(query, true);

export async function installOAuthControlsSchema(query: Writer['query']) {
  await requireOAuthPendingSchema(query);
  await query(`ALTER TABLE ${table}
    DROP CONSTRAINT c4_oauth_pending_state_check,
    ADD CONSTRAINT c4_oauth_pending_state_check CHECK (state = 'pending' OR state = 'stopped'),
    ADD COLUMN version bigint NOT NULL DEFAULT 1,
    ADD CONSTRAINT c4_oauth_pending_version_check CHECK (version >= 1)`);
  await query(`ALTER TABLE ${table} ALTER COLUMN version DROP DEFAULT`);
  await requireOAuthControlsSchema(query);
}

export function createOAuthPendingRequests(grants: Grants, binding: PendingBinding, enabled = false) {
  return async (authority: Authority, action: PendingAction) => {
    const { accountId, id } = authority;
    const readOnly = action.kind === 'list' || action.kind === 'lookup' || action.kind === 'status';
    const result = await grants.sessionTransaction<Outcome>(authority, readOnly,
      async ({ query, actor, claimant, current }) => {
        const installed = await dispatchInstalled(query);
        const phase = installed ? `, (SELECT phase FROM ${dispatchRows} d WHERE d.ordinal = p.ordinal) AS phase` : '';
        const projection = `state, version::text${phase}`;
        if (action.kind === 'list') {
          const { rows } = await query<{ account_id: string; content: string; state: string; request_id: string;
            version: string; phase?: string | null }>(
            `SELECT account_id, content, state, request_id, version::text${phase}
            FROM ${table} p WHERE session_id = $1 ORDER BY ordinal DESC LIMIT $2`, [id, listLimit]);
          return rows.map(({ account_id, content, state, request_id, version, phase }) => {
            const status = dispatchState(state, phase);
            if (!Number.isSafeInteger(Number(account_id)) || Number(account_id) < 1 ||
                !validPendingContent(content)) throw unavailable();
            if (Number(account_id) === accountId) {
              if (!uuid.test(request_id) || !validVersion(version)) throw unavailable();
              return { author: actor, content, status, ...(validState(status) && { requestId: request_id, version }) };
            }
            return { author: `github-${account_id}`, content, status };
          });
        }
        if ('requestId' in action) {
          const where = 'account_id = $1 AND request_id = $2 AND session_id = $3';
          const values = [accountId, action.requestId, id];
          type Row = { state: string; version: string; phase?: string | null };
          if (!current()) return 'missing';
          const result = action.kind === 'status' ?
            await query<Row>(`SELECT ${projection} FROM ${table} p WHERE ${where}`, values) :
            await query<Row>(`UPDATE ${table} SET state = $5, version = version + 1
              WHERE ${where} AND state = $4 AND version = $6 ${installed
                ? `AND NOT EXISTS (SELECT FROM ${dispatchRows} d WHERE d.ordinal = ${table}.ordinal AND d.phase <> 'eligible')`
                : ''} RETURNING state, version::text`,
            [...values, ...(action.kind === 'stop' ? ['pending', 'stopped'] : ['stopped', 'pending']), action.version]);
          const row = result.rows[0];
          if (!row) return action.kind === 'status' ? 'missing' : 'conflict';
          if (!validVersion(row.version)) throw unavailable();
          const status = dispatchState(row.state, row.phase);
          return validState(status) ? { status, version: row.version } : { status };
        }
        const { requestId, content } = action.input;
        if (action.kind === 'lookup') {
          const { rows } = await query<{ session_id: string; content: string; state: string; phase?: string | null }>(
            `SELECT session_id, content, state${phase}
            FROM ${table} p WHERE account_id = $1 AND request_id = $2`, [accountId, requestId]);
          const row = rows[0];
          if (!row) return 'missing';
          return row.session_id === id && row.content === content ? dispatchState(row.state, row.phase) : 'conflict';
        }
        const repo = binding(accountId);
        if (!repo || claimant !== actor) return 'not_holder';
        const existing = await query(`SELECT 1 FROM ${table} WHERE account_id = $1 AND request_id = $2`,
          [accountId, requestId]);
        if (existing.rowCount) return 'conflict';
        const eligible = enabled && installed;
        if (eligible) await requireDispatchDiagnostics(query);
        if (!current()) return 'not_holder';
        const inserted = await query<{ ordinal: string }>(`INSERT INTO ${table}
          (account_id, request_id, session_id, repository_id, repository, content, state, version)
          VALUES ($1, $2, $3, $4, $5, $6, 'pending', 1) RETURNING ordinal`,
        [accountId, requestId, id, repo.repositoryId, repo.repository, content]);
        if (inserted.rowCount !== 1) throw unavailable();
        if (eligible && (await query(`INSERT INTO ${dispatchRows} (ordinal, generation, phase)
          VALUES ($1, $2, 'eligible')`, [inserted.rows[0].ordinal, authority.generation])).rowCount !== 1) throw unavailable();
        return 'pending';
      });
    if (!result?.current()) return;
    // A new read snapshot after commit prevents disclosure based on an older
    // membership or grant snapshot. Holder changes do not revoke author lookup.
    const after = await grants.sessionTransaction(authority, true, async () => {});
    if (result.current() && after?.current()) return {
      value: result.value, current: () => result.current() && after.current(),
    };
  };
}
