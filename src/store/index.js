import pg from 'pg';
import { randomUUID } from 'node:crypto';

const fields = 'request_id AS "requestId", session_id AS "sessionId", text, status, reply, error, activity';

export async function openStore(onLoss = () => {}) {
  const db = new pg.Client({ host: '127.0.0.1', port: 4202, connectionTimeoutMillis: 5000 });
  let closed = false;
  function lost() {
    if (closed) return;
    closed = true;
    onLoss();
  }
  db.on('error', lost);
  db.on('end', lost);
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  const one = async (sql, args) => (await rows(sql, args))[0];
  try {
    await db.connect();
    if (!(await one('SELECT pg_try_advisory_lock(4201) AS held')).held) throw Error('Sessions already owned');
    await db.query(`
      CREATE TABLE IF NOT EXISTS runs (
        seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, request_id TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL, requested_session TEXT, text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued', reply TEXT, error TEXT,
        activity TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS turns ON runs(session_id, seq);
      UPDATE runs SET status='interrupted', activity=CURRENT_TIMESTAMP,
        error='Interrupted by restart. Submit again to retry.' WHERE status='running';
    `);
  } catch (error) {
    closed = true;
    await db.end();
    throw error;
  }

  // Keep reads and worker statements outside any in-flight acceptance transaction.
  let tail = Promise.resolve();
  function serial(work) {
    const result = tail.then(() => {
      if (closed) throw Error('Unavailable');
      return work();
    });
    tail = result.catch(() => {});
    return result;
  }
  return {
    async close() {
      closed = true;
      await tail;
      await db.end();
    },
    list: () => serial(() => rows(`
      SELECT session_id AS "sessionId", status,
        (SELECT text FROM runs WHERE session_id=r.session_id ORDER BY seq LIMIT 1) AS title,
        (SELECT max(activity) FROM runs WHERE session_id=r.session_id) AS activity
      FROM runs r WHERE seq IN (SELECT max(seq) FROM runs GROUP BY session_id)
      ORDER BY activity DESC, seq DESC`)),
    history: id => serial(() => rows(`SELECT ${fields} FROM runs WHERE session_id=$1 ORDER BY seq`, [id])),
    context: id => serial(() => rows(`SELECT text, reply FROM runs
      WHERE session_id=$1 AND status='finished' ORDER BY seq`, [id])),
    accept: ({ requestId, sessionId = null, text }) => serial(async () => {
      await db.query('BEGIN');
      try {
        const prior = await one('SELECT requested_session, text FROM runs WHERE request_id=$1', [requestId]);
        if (prior && (prior.requested_session !== sessionId || prior.text !== text)) throw Error('Conflict');
        if (sessionId !== null && !await one('SELECT 1 FROM runs WHERE session_id=$1', [sessionId])) {
          throw Error('Missing');
        }
        if (!prior) {
          await db.query('INSERT INTO runs(request_id, session_id, requested_session, text) VALUES($1,$2,$3,$4)',
            [requestId, sessionId ?? randomUUID(), sessionId, text]);
        }
        const saved = await one(`SELECT ${fields} FROM runs WHERE request_id=$1`, [requestId]);
        await db.query('COMMIT');
        return saved;
      } catch (error) {
        await db.query('ROLLBACK').catch(lost);
        throw error;
      }
    }),
    claim: () => serial(() => one(`UPDATE runs SET status='running', activity=CURRENT_TIMESTAMP
      WHERE seq=(SELECT min(seq) FROM runs WHERE status='queued')
      AND NOT EXISTS (SELECT 1 FROM runs WHERE status='running') RETURNING ${fields}`)),
    finish: (id, { reply = null, error = null }) => serial(async () =>
      (await db.query(`UPDATE runs SET status=$1, reply=$2, error=$3,
        activity=CURRENT_TIMESTAMP WHERE request_id=$4 AND status='running'`,
      [error ? 'failed' : 'finished', reply, error, id])).rowCount === 1)
  };
}
