import { randomUUID } from 'node:crypto';

export const deliverySchema = `
  CREATE TABLE IF NOT EXISTS intents (
    id TEXT PRIMARY KEY, body JSONB NOT NULL, outcome TEXT
  );
  CREATE TABLE IF NOT EXISTS effects (
    id TEXT NOT NULL, body JSONB NOT NULL, position BIGSERIAL
  );
  CREATE INDEX IF NOT EXISTS effect_ids ON effects(id);`;

// The simulated service commits synchronously on the serialized worker connection.
// After its transaction ends, absence here is a definitive miss, not a timeout.
export async function recoverEffect(db, id) {
  const { rows } = await db.query(`UPDATE intents i SET outcome=(
    SELECT CASE WHEN count(*)=0 THEN 'miss'
      WHEN count(*)=1 AND bool_and(e.body=i.body) THEN 'confirmed'
      ELSE 'ambiguous' END FROM effects e WHERE e.id=i.id
  ) WHERE i.id=$1 RETURNING outcome`, [id]);
  return rows[0].outcome;
}

export const schema = `
  ALTER TABLE runs ADD COLUMN IF NOT EXISTS fingerprint TEXT;
  CREATE TABLE IF NOT EXISTS notes (
    seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, id TEXT UNIQUE NOT NULL,
    author TEXT NOT NULL, request_id TEXT NOT NULL REFERENCES runs(request_id), text TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memory (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1,
    author TEXT NOT NULL, request_id TEXT NOT NULL REFERENCES runs(request_id), text TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS receipts (
    request_id TEXT NOT NULL REFERENCES runs(request_id), call_id TEXT NOT NULL,
    author TEXT NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL, result JSONB NOT NULL,
    PRIMARY KEY(request_id, call_id)
  );`;

const memory = `SELECT m.id, m.text, m.author, m.version, m.request_id AS "runId", r.session_id AS "sessionId"
  FROM memory m JOIN runs r USING(request_id)`;

export const sharedBody = 'archon-lite c2 v1.19 memory\n';

export function sharedMemoryId(requestId) {
  if (typeof requestId !== 'string' || !requestId || requestId.includes('\0') || requestId.length > 100) return null;
  return `c2-shared-${requestId}`;
}

export async function searchMemory(rows, author, text) {
  return rows(`${memory} WHERE ($1::text IS NULL OR m.author=$1) AND strpos(lower(m.text),lower($2))>0
    ORDER BY m.id COLLATE "C" LIMIT 21`, [author ?? null, text ?? '']);
}

// Literal body match for one stored author. Empty text is not this query.
// No case fold, trim, wildcard, rank, or row cap.
export async function matchMemory(rows, author, text) {
  if (typeof author !== 'string' || !/^[1-9]\d{0,19}$/.test(author)) return null;
  if (typeof text !== 'string' || text.length === 0) return null;
  const found = await rows(`${memory} WHERE m.author=$1 AND strpos(m.text,$2)>0 ORDER BY m.id COLLATE "C"`, [author, text]);
  return found.length ? found : null;
}

// Fresh read of one committed row. Id and author are both required. No limit, receipt, or grant.
export async function readMemory(rows, id, author) {
  if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) return null;
  if (typeof author !== 'string' || !/^[1-9]\d{0,19}$/.test(author)) return null;
  const found = await rows(`${memory} WHERE m.id=$1 AND m.author=$2`, [id, author]);
  return found[0] ?? null;
}

// One stored row per run request. Call identity is not part of the key, and a
// failed or conflicting insert does not echo the requested body.
export async function commitShared(rows, run) {
  const id = sharedMemoryId(run?.requestId);
  if (!id || typeof run?.author !== 'string') return null;
  await rows(`INSERT INTO memory(id,text,author,request_id) VALUES($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
    [id, sharedBody, run.author, run.requestId]);
  const [row] = await rows(`${memory} WHERE m.id=$1`, [id]);
  if (!row || row.text !== sharedBody || row.author !== run.author || row.runId !== run.requestId) return null;
  return row;
}

// One passage per public message; internal transitions and receipts are never projected.
const passages = `SELECT r.session_id AS "sessionId", r.request_id AS "runId", r.author,
    r.seq, p.kind, p.text, p.ordinal
  FROM runs r CROSS JOIN LATERAL (
    SELECT 'prompt' AS kind, r.text, 0 AS ordinal
    UNION ALL SELECT 'question', q->>'question', i*2-1 FROM jsonb_array_elements(r.questions) WITH ORDINALITY AS t(q,i)
    UNION ALL SELECT 'answer', q->>'answer', i*2 FROM jsonb_array_elements(r.questions) WITH ORDINALITY AS t(q,i)
    UNION ALL SELECT 'note', text, 1000000+seq FROM notes WHERE request_id=r.request_id
    UNION ALL SELECT 'reply', r.reply, 9223372036854775807
  ) p WHERE p.text IS NOT NULL`;

async function perform(rows, run, { operation, args }) {
  const { id, text, status, author, version } = args;
  switch (operation) {
    case 'sessions.search':
      return rows(`SELECT * FROM (
        SELECT DISTINCT ON (session_id) session_id AS id, status, creator,
          first_value(text) OVER (PARTITION BY session_id ORDER BY seq) AS text
        FROM runs JOIN sessions USING(session_id)
        ORDER BY session_id, (NOT detached AND status IN ('queued','running','waiting','blocked')) DESC,
          CASE WHEN NOT detached AND status IN ('queued','running','waiting','blocked') THEN seq END, activity DESC
      ) s WHERE ($1::text IS NULL OR status=$1) AND strpos(lower(text), lower($2))>0
      ORDER BY id COLLATE "C" LIMIT 21`, [status, text ?? '']);
    case 'passages.search':
    case 'sessions.read':
      return rows(`SELECT "sessionId", "runId", author, kind, text FROM (${passages}) p
        WHERE ($1::text IS NULL OR "sessionId"=$1) AND strpos(lower(text), lower($2))>0
        ORDER BY "sessionId" COLLATE "C", seq, ordinal LIMIT 21`, [id, text ?? '']);
    case 'note.append':
      return rows(`INSERT INTO notes(id, text, author, request_id) VALUES($1,$2,$3,$4)
        RETURNING id, text, author, request_id AS "runId", $5::text AS "sessionId"`,
      [randomUUID(), text, run.author, run.requestId, run.sessionId]);
    case 'memory.search':
      return rows(`${memory} WHERE ($1::text IS NULL OR m.author=$1) AND strpos(lower(m.text),lower($2))>0
        ORDER BY m.id COLLATE "C" LIMIT 21`, [author, text ?? '']);
    case 'memory.read':
      return rows(`${memory} WHERE m.id=$1`, [id]);
    case 'memory.create':
    case 'memory.update': {
      const target = id ?? randomUUID();
      const params = [target, text, run.author, run.requestId];
      if (operation === 'memory.create') {
        await rows('INSERT INTO memory(id,text,author,request_id) VALUES($1,$2,$3,$4)', params);
      } else {
        const changed = await rows(`UPDATE memory SET text=$2, author=$3, request_id=$4, version=version+1
          WHERE id=$1 AND version=$5 RETURNING id`, [...params, version]);
        if (!changed.length) return null;
      }
      return rows(`${memory} WHERE m.id=$1`, [target]);
    }
    default: throw Error('Invalid');
  }
}

export async function act(rows, run, call, bound, edit) {
  const { callId, operation, fingerprint } = call;
  const params = [run.requestId, callId];
  const [saved] = await rows('SELECT fingerprint,result FROM receipts WHERE request_id=$1 AND call_id=$2', params);
  if (saved) {
    if (saved.fingerprint !== fingerprint) return { error: 'Conflict' };
    if (saved.result.error) return { error: 'Conflict' };
    const result = bound(saved.result.items);
    result.incomplete ||= saved.result.incomplete;
    return result;
  }
  if ((await rows('SELECT 1 FROM receipts WHERE request_id=$1 OFFSET 15 LIMIT 1', [run.requestId])).length) {
    return { error: 'Limit' };
  }
  const items = operation === 'workspace.edit' ? await edit() : await perform(rows, run, call);
  const result = items ? bound(items) : { error: 'Conflict' };
  await rows(`INSERT INTO receipts(request_id,call_id,author,operation,fingerprint,result)
    VALUES($1,$2,$3,$4,$5,$6)`, [...params, run.author, operation, fingerprint, result]);
  return result;
}
