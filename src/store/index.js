import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export function openStore(path) {
  const db = new DatabaseSync(path);
  const sql = query => db.prepare(query);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        seq INTEGER PRIMARY KEY, requestId TEXT UNIQUE NOT NULL,
        sessionId TEXT NOT NULL, requestedSession TEXT, text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued', reply TEXT, error TEXT,
        activity TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS turns ON runs(sessionId, seq);
      UPDATE runs SET status='interrupted', activity=CURRENT_TIMESTAMP,
        error='Interrupted by restart. Submit again to retry.'
        WHERE status='running';
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  const fields = 'requestId, sessionId, text, status, reply, error, activity';
  return {
    close: () => db.close(),
    list: () => sql(`
      SELECT sessionId, status,
        (SELECT text FROM runs WHERE sessionId=r.sessionId ORDER BY seq LIMIT 1) AS title,
        (SELECT max(activity) FROM runs WHERE sessionId=r.sessionId) AS activity
      FROM runs r WHERE seq IN (SELECT max(seq) FROM runs GROUP BY sessionId)
      ORDER BY activity DESC, seq DESC`).all(),
    history: id => sql(`SELECT ${fields} FROM runs WHERE sessionId=? ORDER BY seq`).all(id),
    context: id => sql(`SELECT text, reply FROM runs
      WHERE sessionId=? AND status='finished' ORDER BY seq`).all(id).map(row => ({ ...row })),
    accept({ requestId, sessionId = null, text }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const prior = sql(`SELECT ${fields}, requestedSession FROM runs WHERE requestId=?`).get(requestId);
        if (prior && (prior.requestedSession !== sessionId || prior.text !== text)) throw Error('Conflict');
        if (sessionId !== null && !sql('SELECT 1 FROM runs WHERE sessionId=?').get(sessionId)) {
          throw Error('Missing');
        }
        if (!prior) {
          sql('INSERT INTO runs(requestId, sessionId, requestedSession, text) VALUES(?,?,?,?)')
            .run(requestId, sessionId ?? randomUUID(), sessionId, text);
        }
        const saved = sql(`SELECT ${fields} FROM runs WHERE requestId=?`).get(requestId);
        db.exec('COMMIT');
        return saved;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    claim: () => sql(`UPDATE runs SET status='running', activity=CURRENT_TIMESTAMP
      WHERE seq=(SELECT min(seq) FROM runs WHERE status='queued') RETURNING ${fields}`).get(),
    finish: (id, { reply = null, error = null }) => sql(`UPDATE runs SET status=?, reply=?, error=?,
      activity=CURRENT_TIMESTAMP WHERE requestId=? AND status='running'`)
      .run(error ? 'failed' : 'finished', reply, error, id).changes === 1
  };
}
