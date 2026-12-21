import { hasSecret, uuid } from '../conversation/note-store.ts';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import type { Writer } from '../conversation/snapshot-store.ts';

const table = 'public.c4_oauth_pending';
const unavailable = () => new Error('Private OAuth pending storage unavailable');
const listLimit = 20;
export const maxPendingEnvelope = 4096;
type Input = { requestId: string; content: string };
export type PendingAction = { kind: 'list' } | { kind: 'submit' | 'lookup'; input: Input };
type Binding = { repositoryId: number; repository: string };
export type PendingBinding = (accountId: number) => Binding | undefined;
type Grants = Pick<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'sessionTransaction'>;
type Authority = Parameters<Grants['sessionTransaction']>[0];
type Pending = { author: string; content: string; status: 'pending' };
type Outcome = Pending[] | 'pending' | 'missing' | 'conflict' | 'not_holder';

function validContent(content: string) {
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
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    const match = envelope.exec(text);
    if (!match || match[1] === match[3]) return;
    const entries = match[1] === 'requestId' ? [match[2], match[4]] : [match[4], match[2]];
    const [requestId, content] = entries.map((value): unknown => JSON.parse(value));
    if (typeof requestId === 'string' && uuid.test(requestId) && typeof content === 'string' && validContent(content))
      return { requestId, content };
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

export async function requireOAuthPendingSchema(query: Writer['query']) {
  const { rows } = await query<{ valid: boolean; constraints: string[] }>(`SELECT
    c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relrowsecurity AND NOT c.relispartition
    AND current_setting('server_encoding') = 'UTF8'
    AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal)
    AND NOT EXISTS (SELECT FROM pg_rewrite WHERE ev_class = c.oid)
    AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent = c.oid OR inhrelid = c.oid)
    AND (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod) ||
      CASE WHEN attnotnull THEN '!' ELSE '' END || attidentity::text, ' ' ORDER BY attnum)
      FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) =
      'ordinal:bigint!a account_id:bigint! request_id:uuid! session_id:text! repository_id:bigint! repository:text! content:text! state:text!'
    AND EXISTS (SELECT FROM pg_class s
      WHERE s.oid = pg_get_serial_sequence('${table}', 'ordinal')::regclass
        AND s.relkind = 'S' AND s.relpersistence = 'p')
    AND NOT EXISTS (SELECT FROM pg_attrdef WHERE adrelid = c.oid)
    AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = c.oid AND (NOT convalidated OR condeferrable))
    AND (SELECT count(*) = 2 AND bool_and(indisvalid AND indisready AND indislive AND indimmediate)
      FROM pg_index WHERE indrelid = c.oid AND indisunique)
    AND EXISTS (SELECT FROM pg_index WHERE indrelid = c.oid AND indisvalid AND indisready AND indislive
      AND pg_get_indexdef(indexrelid) = 'CREATE INDEX c4_oauth_pending_session ON ${table} USING btree (session_id, ordinal DESC)')
    AS valid,
    ARRAY(SELECT regexp_replace(pg_get_constraintdef(oid), '[[:space:]()]', '', 'g')
      FROM pg_constraint WHERE conrelid = c.oid AND contype <> 'n' AND convalidated AND NOT condeferrable) AS constraints
    FROM pg_class c WHERE c.oid = to_regclass('${table}')`);
  const expected = [
    'PRIMARYKEYordinal', 'UNIQUEaccount_id,request_id', 'FOREIGNKEYsession_idREFERENCESpublic.c4_sessionid',
    "CHECKaccount_id>0ANDaccount_id<='9007199254740991'::bigint",
    "CHECKrepository_id>0ANDrepository_id<='9007199254740991'::bigint",
    'CHECKlengthrepository>=1ANDlengthrepository<=128', 'CHECKoctet_lengthcontent>=1ANDoctet_lengthcontent<=512',
    "CHECKstate='pending'::text",
  ];
  if (!rows[0]?.valid || rows[0].constraints.length !== expected.length ||
      !expected.every(definition => rows[0].constraints.includes(definition))) throw unavailable();
}

export function createOAuthPendingRequests(grants: Grants, binding: PendingBinding) {
  return async (authority: Authority, action: PendingAction) => {
    const { accountId, id } = authority;
    const result = await grants.sessionTransaction<Outcome>(authority, action.kind !== 'submit',
      async ({ query, actor, claimant, current }) => {
        if (action.kind === 'list') {
          const { rows } = await query<{ account_id: string; content: string; state: string }>(`SELECT account_id, content, state
            FROM ${table} WHERE session_id = $1 ORDER BY ordinal DESC LIMIT $2`, [id, listLimit]);
          return rows.map(({ account_id, content, state }) => {
            if (state !== 'pending' || !Number.isSafeInteger(Number(account_id)) || Number(account_id) < 1 ||
                !validContent(content)) throw unavailable();
            return { author: `github-${account_id}`, content, status: state };
          });
        }
        const { requestId, content } = action.input;
        if (action.kind === 'lookup') {
          const { rows } = await query<{ session_id: string; content: string; state: string }>(`SELECT session_id, content, state
            FROM ${table} WHERE account_id = $1 AND request_id = $2`, [accountId, requestId]);
          const row = rows[0];
          if (!row) return 'missing';
          if (row.state !== 'pending') throw unavailable();
          return row.session_id === id && row.content === content ? 'pending' : 'conflict';
        }
        const repo = binding(accountId);
        if (!repo || claimant !== actor) return 'not_holder';
        const existing = await query(`SELECT 1 FROM ${table} WHERE account_id = $1 AND request_id = $2`,
          [accountId, requestId]);
        if (existing.rowCount) return 'conflict';
        if (!current()) return 'not_holder';
        const inserted = await query(`INSERT INTO ${table} (account_id, request_id, session_id, repository_id, repository, content, state)
          VALUES ($1, $2, $3, $4, $5, $6, 'pending')`, [accountId, requestId, id, repo.repositoryId, repo.repository, content]);
        if (inserted.rowCount !== 1) throw unavailable();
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
