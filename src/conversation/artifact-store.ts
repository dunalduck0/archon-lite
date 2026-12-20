import { randomUUID } from 'node:crypto';
import { hasSecret, uuid } from './note-store.ts';
import { validTranscriptText, type Writer } from './snapshot-store.ts';

export const artifactActions = ['create', 'list', 'detail'] as const;
type Action = typeof artifactActions[number];
export type ArtifactFailure = 'invalid_request' | 'artifact_text_refused' | 'unauthorized' | 'forbidden' |
  'not_found' | 'artifact_conflict' | 'artifact_limit';
type Metadata = { id: string; sessionId: string; author: string; title: string };
type Artifact = Metadata & { body: string };
type Result = ArtifactFailure | Metadata | Artifact | { items: Metadata[]; next: string | null };
type Operation =
  | { action: 'create'; sessionId: string; requestId: string; title: string; body: string }
  | { action: 'list'; sessionId: string; before: string | null }
  | { action: 'detail'; sessionId: string; id: string };

const pageSize = 20;
const sessionLimit = 50;
const workspaceLimit = 1000;
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const bounded = (value: unknown, bytes: number, controls: RegExp): value is string =>
  typeof value === 'string' && validTranscriptText(value) && Buffer.byteLength(value) <= bytes && !controls.test(value);
const metadata = 'id, session_id AS "sessionId", author, title';

function parse(action: Action, input: Record<string, unknown>, sessionIdPattern: RegExp): Operation | ArtifactFailure {
  const { sessionId, id, before = null, requestId, title, body } = input;
  if (typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId)) return 'invalid_request';
  const keys = (...allowed: string[]) => Object.keys(input).every(key => key === 'sessionId' || allowed.includes(key));
  if (action === 'list') return keys('before') && (before === null || isUuid(before))
    ? { action, sessionId, before } : 'invalid_request';
  if (action === 'detail') return keys('id') && isUuid(id)
    ? { action, sessionId, id } : 'invalid_request';
  if (!keys('requestId', 'title', 'body') || !isUuid(requestId) ||
      !bounded(title, 120, /[\u0000-\u001f\u007f-\u009f]/u) ||
      !bounded(body, 8192, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u)) return 'invalid_request';
  if (hasSecret({ title, body })) return 'artifact_text_refused';
  return { action, sessionId, requestId, title, body };
}

export async function installArtifacts(writer: Writer, origin: 'init' | 'upgrade', token: string) {
  const uuidCheck = (column: string) => `CHECK (${column}::text ~ '${uuid.source}')`;
  await writer.query(String.raw`ALTER TABLE public.c4_workspace DROP CONSTRAINT c4_workspace_version_check;
    UPDATE public.c4_workspace SET version = 4 WHERE id = 1;
    ALTER TABLE public.c4_workspace ADD CONSTRAINT c4_workspace_version_check CHECK (version = 4);
    CREATE TABLE public.c4_artifact_upgrade (
      workspace_id integer PRIMARY KEY REFERENCES public.c4_workspace(id) CHECK (workspace_id = 1),
      origin text NOT NULL CHECK (origin IN ('init', 'upgrade')),
      token uuid NOT NULL ${uuidCheck('token')}
    );
    CREATE TABLE public.c4_artifact (
      ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK (ordinal > 0),
      id uuid NOT NULL UNIQUE ${uuidCheck('id')},
      workspace_id integer NOT NULL CHECK (workspace_id = 1),
      session_id text NOT NULL,
      author text NOT NULL,
      request_id uuid NOT NULL ${uuidCheck('request_id')},
      title text NOT NULL CHECK (octet_length(title) BETWEEN 1 AND 120 AND title !~ '[\u0001-\u001f\u007f-\u009f]'),
      body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8192 AND body !~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f]'),
      UNIQUE (workspace_id, author, request_id),
      FOREIGN KEY (workspace_id, session_id) REFERENCES public.c4_session(workspace_id, id),
      FOREIGN KEY (workspace_id, author) REFERENCES public.c4_membership(workspace_id, actor)
    );
    CREATE INDEX c4_artifact_session_order ON public.c4_artifact (workspace_id, session_id, ordinal DESC)`);
  await writer.query('INSERT INTO public.c4_artifact_upgrade (workspace_id, origin, token) VALUES (1, $1, $2)', [origin, token]);
}

export async function artifactMarker(writer: Writer) {
  const { rows: [state] } = await writer.query<{ origin: 'init' | 'upgrade'; token: string; valid: boolean }>(`SELECT origin, token,
    (SELECT count(*) FROM public.c4_artifact) <= $1
    AND NOT EXISTS (SELECT FROM public.c4_artifact GROUP BY session_id HAVING count(*) > $2)
    AND NOT EXISTS (SELECT FROM public.c4_artifact a LEFT JOIN public.c4_session s
      ON (s.workspace_id, s.id) = (a.workspace_id, a.session_id) LEFT JOIN public.c4_membership m
      ON (m.workspace_id, m.actor) = (a.workspace_id, a.author) WHERE s.id IS NULL OR m.actor IS NULL)
    AND NOT EXISTS (SELECT FROM public.c4_artifact WHERE btrim(title, $3) = '' OR btrim(body, $3) = '')
    AS valid FROM public.c4_artifact_upgrade WHERE workspace_id = 1`,
  [workspaceLimit, sessionLimit, '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff']);
  return state?.valid ? { origin: state.origin, token: state.token } : undefined;
}

type Run = (action: () => Promise<Result>, guard: { allowed: () => boolean; denied: Result }) => Promise<Result>;

export function workspaceArtifacts(writer: Writer, run: Run, sessionIdPattern: RegExp) {
  return {
    execute(actor: string, action: Action, input: Record<string, unknown>, allowed: () => boolean): Promise<Result> {
      return run(async () => {
        if (!(await writer.query(`SELECT 1 FROM public.c4_membership WHERE workspace_id = 1 AND actor = $1 FOR SHARE`,
          [actor])).rowCount) return 'forbidden';
        const op = parse(action, input, sessionIdPattern);
        if (typeof op === 'string') return op;
        if (!(await writer.query(`SELECT 1 FROM public.c4_session WHERE workspace_id = 1 AND id = $1 FOR SHARE`,
          [op.sessionId])).rowCount) return 'not_found';
        if (op.action === 'create') {
          const original = (await writer.query<Artifact>(`SELECT ${metadata}, body FROM public.c4_artifact
            WHERE workspace_id = 1 AND author = $1 AND request_id = $2`, [actor, op.requestId])).rows[0];
          if (original) {
            if (hasSecret(original)) return 'artifact_text_refused';
            const { body, ...receipt } = original;
            return original.sessionId === op.sessionId && original.title === op.title && body === op.body
              ? receipt : 'artifact_conflict';
          }
          const { rows: [receipt] } = await writer.query<Metadata>(`INSERT INTO public.c4_artifact
            (id, workspace_id, session_id, author, request_id, title, body)
            SELECT $1, 1, $2, $3, $4, $5, $6
            WHERE (SELECT count(*) FROM public.c4_artifact WHERE workspace_id = 1) < $7
              AND (SELECT count(*) FROM public.c4_artifact WHERE workspace_id = 1 AND session_id = $2) < $8
            RETURNING ${metadata}`, [randomUUID(), op.sessionId, actor, op.requestId, op.title, op.body, workspaceLimit, sessionLimit]);
          return receipt ?? 'artifact_limit';
        }
        if (op.action === 'detail') {
          const { rows: [artifact] } = await writer.query<Artifact>(`SELECT ${metadata}, body FROM public.c4_artifact
            WHERE workspace_id = 1 AND session_id = $1 AND id = $2`, [op.sessionId, op.id]);
          return !artifact ? 'not_found' : hasSecret(artifact) ? 'artifact_text_refused' : artifact;
        }
        let ordinal: string | null = null;
        if (op.before !== null) {
          const { rows: [anchor] } = await writer.query<{ ordinal: string }>(`SELECT ordinal::text FROM public.c4_artifact
            WHERE workspace_id = 1 AND session_id = $1 AND id = $2`, [op.sessionId, op.before]);
          if (!anchor) return 'invalid_request';
          ordinal = anchor.ordinal;
        }
        const { rows } = await writer.query<Metadata>(`SELECT ${metadata} FROM public.c4_artifact
          WHERE workspace_id = 1 AND session_id = $1 AND ($2::bigint IS NULL OR ordinal < $2)
          ORDER BY ordinal DESC LIMIT $3`, [op.sessionId, ordinal, pageSize + 1]);
        const items = rows.slice(0, pageSize);
        if (items.some(item => hasSecret({ title: item.title, body: '' }))) return 'artifact_text_refused';
        return { items, next: rows.length > pageSize ? items[pageSize - 1].id : null };
      }, { allowed, denied: 'unauthorized' });
    },
  };
}
