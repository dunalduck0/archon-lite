import { validTranscriptText, type Writer } from './snapshot-store.ts';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const secret = /(?:github_pat_[a-z0-9_]{20,}|gh[pousr]_[a-z0-9]{20,}|sk-(?:[a-z0-9_-]{20,})|AKIA[A-Z0-9]{16}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|[a-z][a-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]+@)/i;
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

export const hasSecret = ({ title, body }: Text) => secret.test(title) || secret.test(body);
const bounded = (value: string, min: number, max: number) =>
  validTranscriptText(value) && Array.from(value).length >= min && Array.from(value).length <= max;
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;

function parse(action: NoteAction, body: Record<string, unknown>): Operation | NoteFailure {
  const { id, before = null, creator = null, query = null, prior, requestId } = body;
  const keys = (...allowed: string[]) => Object.keys(body).every(key => allowed.includes(key));
  if (action === 'list') {
    if (!keys('creator', 'query', 'before') || (before !== null && !integer(before)) ||
        (creator !== null && creator !== 'alice' && creator !== 'bob') ||
        (query !== null && typeof query !== 'string')) return 'invalid_request';
    if (query !== null && secret.test(query)) return 'note_text_refused';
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
    );
    CREATE TABLE public.c4_note (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK (id > 0),
      workspace_id integer NOT NULL CHECK (workspace_id = 1),
      creator text NOT NULL,
      request_id uuid NOT NULL CHECK (request_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
      revision integer NOT NULL CHECK (revision BETWEEN 1 AND 50),
      UNIQUE (id, creator),
      UNIQUE (workspace_id, creator, request_id),
      FOREIGN KEY (workspace_id, creator) REFERENCES public.c4_membership(workspace_id, actor)
    );
    CREATE TABLE public.c4_note_revision (
      note_id integer NOT NULL,
      revision integer NOT NULL CHECK (revision BETWEEN 1 AND 50),
      actor text NOT NULL,
      saved_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(saved_at)),
      title text NOT NULL CHECK (char_length(title) BETWEEN 5 AND 120),
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4096),
      PRIMARY KEY (note_id, revision),
      FOREIGN KEY (note_id, actor) REFERENCES public.c4_note(id, creator)
    );
    ALTER TABLE public.c4_note ADD FOREIGN KEY (id, revision)
      REFERENCES public.c4_note_revision(note_id, revision) DEFERRABLE INITIALLY DEFERRED`);
  await writer.query('INSERT INTO public.c4_notes_upgrade (workspace_id, origin, token) VALUES (1, $1, $2)', [origin, token]);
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
