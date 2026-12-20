import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deliverySchema, recoverEffect } from './actions.js';

export const schema = `${deliverySchema}
  CREATE SEQUENCE IF NOT EXISTS simulated_number;
  CREATE TABLE IF NOT EXISTS simulated (
    request_id TEXT PRIMARY KEY REFERENCES runs(request_id), state JSONB NOT NULL
  );`;

// Record facts only. Neither recovery nor a late response can change scheduling.
async function settle(db, id) {
  const { rows: [row] } = await db.query('SELECT body,outcome FROM intents WHERE id=$1 FOR UPDATE', [id]);
  if (row.outcome) return row.outcome;
  const outcome = await recoverEffect(db, id);
  const { run, operation, after } = row.body;
  const { rows: [{ target }] } = await db.query('SELECT target FROM runs WHERE request_id=$1 FOR UPDATE', [run]);
  const d = target.delivery;
  if (outcome === 'ambiguous') d.ambiguous = true;
  if (outcome === 'confirmed') {
    d.head = after.head;
    if (operation === 'merge') d.confirmedMerge = after.head;
    if (operation === 'push') {
      d.published.push({ digest: target.digest, revision: target.revision, paths: target.paths });
      delete d.repair;
    }
    if (after.number) d.pr = after;
    target.phase = `${operation} confirmed`;
  }
  await db.query('UPDATE runs SET target=$2 WHERE request_id=$1', [run, target]);
  return outcome;
}

export async function reconcileIntents(db) {
  await db.query('BEGIN');
  try {
    const { rows } = await db.query('SELECT id FROM intents WHERE outcome IS NULL');
    for (const { id } of rows) await settle(db, id);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export function deliveryStore(db, transaction, authorize, publish, one) {
  const remote = async id => (await one('SELECT state FROM simulated WHERE request_id=$1 FOR UPDATE', [id]))?.state;
  const verified = target => target.build === 'passed' && target.test === 'passed' &&
    target.delivery.verified === target.revision;
  return {
    // Fixture ingress only. Observations cannot move the branch or merge it.
    observe: (id, evidence) => transaction(async () => {
      const state = await remote(id);
      if (!state?.number || state.merged || state.head !== evidence.head) throw Error('Conflict');
      // In this fixture a thread is identified by checked text on a specific
      // head. Polling the same question again must not recreate a reply.
      if (evidence.threads.some(t => t.kind === 'question')) {
        const { rows } = await db.query(`SELECT DISTINCT entry->>'question' AS question
          FROM effects e CROSS JOIN LATERAL jsonb_array_elements(e.body->'change') entry
          WHERE body->>'run'=$1 AND body->>'operation'='reply' AND body->>'head'=$2`, [id, state.head]);
        const answered = new Set(rows.map(r => r.question));
        evidence.threads = evidence.threads.filter(t => t.kind !== 'question' || !answered.has(t.text));
      }
      state.evidence = evidence;
      await db.query('UPDATE simulated SET state=$2 WHERE request_id=$1', [id, state]);
    }),
    poll: () => transaction(async () => (await db.query(`UPDATE runs r SET status='queued',
      version=version+1, activity=clock_timestamp() FROM simulated s
      WHERE r.request_id=s.request_id AND r.status='waiting' AND r.target->'delivery'->>'waiting'='true'
      AND s.state IS DISTINCT FROM r.target->'delivery'->'pr'`)).rowCount),
    planEffect: (run, admit, decide) => transaction(async () => {
      const pending = await one(`SELECT id FROM intents WHERE body->>'run'=$1 AND outcome IS NULL`, [run.requestId]);
      if (pending) await settle(db, pending.id);
      const target = await authorize(run, admit);
      const before = await remote(run.requestId);
      const step = decide(target, before);
      const d = target.delivery;
      d.waiting = !!step.wait;
      await publish(run, target);
      if (!step.operation) return step;
      if (!verified(target)) throw Error('Unavailable');
      const { operation, after, change } = step;
      if (operation === 'open') after.number = (await one(`SELECT nextval('simulated_number')::int AS n`)).n;
      const id = randomUUID();
      const body = { run: run.requestId, author: run.author, fence: run.version, repository: target.repositoryId,
        branch: d.branch, number: after.number, head: target.digest, revision: target.revision,
        operation, change, before, after };
      await db.query('INSERT INTO intents(id,body) VALUES($1,$2)', [id, body]);
      return { id, operation };
    }),
    // Independent simulated service commit. A competing observation invalidates
    // the prepared mutation; the worker must read current evidence again.
    dispatchEffect: (run, admit, id, eligible) => transaction(async () => {
      const target = await authorize(run, admit);
      const { body } = await one('SELECT body FROM intents WHERE id=$1 AND outcome IS NULL FOR UPDATE', [id]);
      const state = await remote(run.requestId);
      if (body.run !== run.requestId || body.author !== run.author || body.fence !== run.version ||
          body.repository !== target.repositoryId || body.branch !== target.delivery.branch ||
          !verified(target) || body.revision !== target.revision || body.head !== target.digest ||
          !isDeepStrictEqual(body.before, state) ||
          (body.operation === 'merge' && (state.head !== target.digest || !eligible(state.evidence, state.head)))) return false;
      await db.query(`INSERT INTO simulated VALUES($1,$2) ON CONFLICT(request_id)
        DO UPDATE SET state=excluded.state`, [run.requestId, body.after]);
      await db.query('INSERT INTO effects VALUES($1,$2)', [id, body]);
      return true;
    }),
    settle: id => transaction(() => settle(db, id))
  };
}
