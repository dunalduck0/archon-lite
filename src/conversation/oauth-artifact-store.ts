import { createHash } from 'node:crypto';
import { hasSecret, oauthMemoryCatalog, uuid } from './note-store.ts';
import type { Writer } from './snapshot-store.ts';

const schema = 'c4_oauth_artifacts';
const table = `${schema}.c4_artifact`;
const unavailable = () => new Error('Private OAuth artifacts unavailable');
const catalogFingerprint = '71d2e1aef7b97b2d4bc08004df3b9467dfac0c6a0358dc821803d9cbebb22683';
const titleBytes = 120;
const bodyBytes = 8192;
const pageSize = 20;
type Connection = Pick<Writer, 'query'>;

function marker(identity: string, fingerprint: string) {
  return `OAuth Session artifacts ${createHash('sha256').update(`${identity}:${fingerprint}`).digest('hex')}`;
}

export async function requireOAuthArtifacts(connection: Connection) {
  const found = await oauthMemoryCatalog(connection, schema);
  if (found.fingerprint !== catalogFingerprint || found.marker !== marker(found.identity, found.fingerprint))
    throw unavailable();
}

export async function installOAuthArtifacts(writer: Writer) {
  await writer.query(`CREATE SCHEMA ${schema};
    CREATE TABLE ${table} (
      workspace_id integer NOT NULL CHECK (workspace_id = 1),
      session_id text NOT NULL,
      id uuid NOT NULL CHECK (id::text ~ '${uuid.source}'),
      author text NOT NULL CHECK (author ~ '^github-[1-9][0-9]{0,15}$'),
      ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE CHECK (ordinal > 0),
      title text NOT NULL CHECK (octet_length(title) BETWEEN 1 AND ${titleBytes} AND title ~ '[^[:space:]]'),
      body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND ${bodyBytes} AND body ~ '[^[:space:]]'),
      PRIMARY KEY (workspace_id, session_id, id),
      FOREIGN KEY (workspace_id, session_id) REFERENCES public.c4_session(workspace_id, id),
      FOREIGN KEY (workspace_id, author) REFERENCES public.c4_membership(workspace_id, actor)
    );
    CREATE INDEX c4_artifact_session_order ON ${table} (workspace_id, session_id, ordinal DESC)`);
  const found = await oauthMemoryCatalog(writer, schema);
  await writer.query(`COMMENT ON SCHEMA ${schema} IS '${marker(found.identity, found.fingerprint)}'`);
  await requireOAuthArtifacts(writer);
  const { rows } = await writer.query<{ empty: boolean }>(`SELECT
    NOT EXISTS (SELECT FROM ${table}) AND
    (SELECT last_value = 1 AND NOT is_called FROM ${schema}.c4_artifact_ordinal_seq) AS empty`);
  if (rows[0]?.empty !== true) throw unavailable();
}

export type ArtifactRead =
  | { kind: 'list'; sessionId: string; before: string | null }
  | { kind: 'detail'; sessionId: string; id: string };
type Metadata = { id: string; author: string; title: string };
type Result = { items: Metadata[]; next: string | null } | (Metadata & { body: string }) | 'missing' | 'invalid';
type SourceRow = { id: string; author: string | null; title: string | null; body?: string | null };

function screenText(text: string | null | undefined, bytes: number, controls: RegExp): text is string {
  return !!text?.trim() && Buffer.byteLength(text) <= bytes && !controls.test(text);
}

function metadata({ id, author, title }: SourceRow): Metadata {
  if (!uuid.test(id) || !author || !/^github-[1-9]\d{0,15}$/.test(author) ||
      !Number.isSafeInteger(Number(author.slice(7))) ||
      !screenText(title, titleBytes, /[\x00-\x1f\x7f-\x9f]/) || hasSecret({ title, body: author }))
    throw unavailable();
  return { id, author, title };
}

export async function readOAuthArtifacts(connection: Connection, operation: ArtifactRead,
  withinDeadline: () => void): Promise<Result> {
  // The caller has already checked current membership, target Session and catalog in this snapshot.
  const { sessionId } = operation;
  const { rows } = await connection.query<{ overflow: boolean }>(`SELECT
      EXISTS (SELECT FROM ${table} WHERE workspace_id = 1 OFFSET 1000 LIMIT 1) OR
      EXISTS (SELECT FROM ${table} WHERE workspace_id = 1 AND session_id = $1 OFFSET 50 LIMIT 1) AS overflow`, [sessionId]);
  withinDeadline();
  if (rows[0]?.overflow !== false) throw unavailable();
  const columns = `id::text,
    CASE WHEN octet_length(author) <= 23 AND EXISTS (SELECT FROM public.c4_membership m
      WHERE m.workspace_id = 1 AND m.actor = author) THEN author END AS author,
    CASE WHEN octet_length(title) <= ${titleBytes} THEN title END AS title`;
  if (operation.kind === 'detail') {
    const { rows: [row] } = await connection.query<SourceRow>(`SELECT ${columns},
      CASE WHEN octet_length(body) <= ${bodyBytes} THEN body END AS body
      FROM ${table} WHERE workspace_id = 1 AND session_id = $1 AND id = $2`, [sessionId, operation.id]);
    withinDeadline();
    if (!row) return 'missing';
    const stored = metadata(row);
    if (!screenText(row.body, bodyBytes, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/) ||
        hasSecret({ title: stored.title, body: row.body })) throw unavailable();
    return { ...stored, body: row.body };
  }
  const { before } = operation;
  let ordinal: string | null = null;
  if (before !== null) {
    const cursor = await connection.query<{ ordinal: string }>(`SELECT ordinal::text FROM ${table}
      WHERE workspace_id = 1 AND session_id = $1 AND id = $2`, [sessionId, before]);
    withinDeadline();
    if (!cursor.rows[0]) return 'invalid';
    ordinal = cursor.rows[0].ordinal;
  }
  const page = await connection.query<SourceRow>(`SELECT ${columns} FROM ${table}
    WHERE workspace_id = 1 AND session_id = $1 AND ($2::bigint IS NULL OR ordinal < $2)
    ORDER BY ordinal DESC LIMIT ${pageSize + 1}`, [sessionId, ordinal]);
  const screened = page.rows.map(row => {
    withinDeadline();
    return metadata(row);
  });
  const items = screened.slice(0, pageSize);
  return { items, next: screened.length > pageSize ? items[pageSize - 1].id : null };
}
