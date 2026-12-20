import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deliverySchema, recoverEffect } from './actions.js';

export const schema = `${deliverySchema}
  CREATE SEQUENCE IF NOT EXISTS simulated_number;
  CREATE TABLE IF NOT EXISTS simulated (
    request_id TEXT PRIMARY KEY, state JSONB NOT NULL
  );`;

// Record facts only. Neither recovery nor a late response can change scheduling.
async function settle(db, id, scope) {
  const { rows: [row] } = await db.query('SELECT body,outcome FROM intents WHERE id=$1 FOR UPDATE', [id]);
  if (row.outcome) return row.outcome;
  const { rows: [saved] } = await db.query(`SELECT author,target FROM runs WHERE request_id=$1 FOR UPDATE`, [row.body.run]);
  if (saved.author !== row.body.author || saved.target.repositoryId !== row.body.repository) throw Error('Isolation failed');
  await scope(saved.author, saved.target.repositoryId, 'reconcile');
  const outcome = await recoverEffect(db, id);
  const { run, operation, after } = row.body;
  const { target } = saved;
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

// The operator may be starting from an older local journal. The service is
// authoritative, including writes whose intent hadn't yet been backed up.
async function currentEffects(db, scope, validate) {
  const { rows } = await db.query(`SELECT e.id,e.body,i.body AS local,i.outcome,r.author,r.target
    FROM effects e LEFT JOIN intents i USING(id)
    LEFT JOIN runs r ON r.request_id=e.body->>'run' ORDER BY e.position`);
  const seen = new Set(), latest = new Map();
  for (const { id, body, local, outcome, author, target } of rows) {
    if (!target?.delivery || author !== body.author || target.repositoryId !== body.repository ||
        target.delivery.branch !== body.branch) throw Error('Isolation failed');
    await scope(author, body.repository, 'reconcile');
    if (seen.has(id) || (local && !isDeepStrictEqual(body, local)) || (outcome && outcome !== 'confirmed'))
      throw Error('Ambiguous effect');
    seen.add(id);
    const prior = latest.get(body.run);
    validate(target, body, prior);
    latest.set(body.run, body.after);
    if (!local) await db.query('INSERT INTO intents(id,body) VALUES($1,$2)', [id, body]);
    if (!outcome) {
      if (target.digest !== body.head || target.revision !== body.revision ||
          target.delivery.verified !== body.revision || target.build !== 'passed' || target.test !== 'passed')
        throw Error('Unverified revision');
      if (await settle(db, id, scope) !== 'confirmed') throw Error('Ambiguous effect');
    }
  }
  const states = await db.query('SELECT request_id,state FROM simulated');
  if (states.rowCount !== latest.size) throw Error('Missing service state');
  const numbers = new Set();
  for (const { request_id, state } of states.rows) {
    const last = latest.get(request_id);
    if (!last || state.author !== last.author || state.repository !== last.repository || state.branch !== last.branch)
      throw Error('Isolation failed');
    if (!isDeepStrictEqual(last, last.merged ? state : { ...state, evidence: last.evidence }))
      throw Error('Conflicting service state');
    if (state.number && numbers.has(state.number)) throw Error('Ambiguous effect');
    if (state.number) numbers.add(state.number);
    validate(null, null, state);
  }
  if ((await db.query(`SELECT FROM intents i WHERE outcome='ambiguous' OR
    (outcome='confirmed' AND NOT EXISTS (SELECT FROM effects e WHERE e.id=i.id)) LIMIT 1`)).rowCount)
    throw Error('Missing effect');
}

export async function reconcileIntents(db, scope, recovery, service) {
  await db.query('BEGIN');
  try {
    if (recovery) {
      await service.load(db);
      await currentEffects(db, scope, recovery.effect);
    }
    const { rows } = await db.query('SELECT id FROM intents WHERE outcome IS NULL');
    for (const { id } of rows) {
      try { await settle(db, id, scope); }
      catch (error) {
        if (recovery || !['Unauthorized','Repository denied'].includes(error.message)) throw error;
      }
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export function deliveryStore(db, transaction, authorize, publish, one, scope, service) {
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
      service?.publish(id, state);
    }),
    poll: () => transaction(async () => {
      const { rows } = await db.query(`SELECT request_id,author,target FROM runs
        WHERE status='waiting' AND target#>>'{delivery,waiting}'='true' FOR UPDATE`);
      let changed = false;
      for (const { request_id, author, target } of rows) {
        let error = null;
        try {
          await scope(author, target.repositoryId, 'observe');
          // Recovery can confirm a newer merge before this wait is polled.
          // Run the ordinary fenced completion path even if the PR now matches.
          if (!target.delivery.confirmedMerge && isDeepStrictEqual(await remote(request_id), target.delivery.pr)) continue;
        } catch (e) {
          if (e.message !== 'Repository denied') throw e;
          error = 'Repository denied. Restore author access, Stop then Resume.';
        }
        await db.query(`UPDATE runs SET status=$2,error=$3,version=version+1,activity=clock_timestamp()
          WHERE request_id=$1`, [request_id, error ? 'blocked' : 'queued', error]);
        changed = true;
      }
      return changed;
    }),
    planEffect: (run, admit, decide) => transaction(async () => {
      const pending = await one(`SELECT id FROM intents WHERE body->>'run'=$1 AND outcome IS NULL`, [run.requestId]);
      const target = await authorize(run, admit);
      if (pending) {
        await settle(db, pending.id, scope);
        return { reconciled: true };
      }
      await scope(run.author, target.repositoryId, 'observe');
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
      if (body.author !== run.author || body.run !== run.requestId || body.repository !== target.repositoryId)
        throw Error('Isolation failed');
      await scope(run.author, target.repositoryId, 'observe');
      const state = await remote(run.requestId);
      if (body.fence !== run.version || body.branch !== target.delivery.branch ||
          !verified(target) || body.revision !== target.revision || body.head !== target.digest ||
          !isDeepStrictEqual(body.before, state) ||
          (body.operation === 'merge' && (state.head !== target.digest || !eligible(state.evidence, state.head)))) return false;
      await scope(run.author, target.repositoryId, body.operation);
      await db.query(`INSERT INTO simulated VALUES($1,$2) ON CONFLICT(request_id)
        DO UPDATE SET state=excluded.state`, [run.requestId, body.after]);
      await db.query('INSERT INTO effects VALUES($1,$2)', [id, body]);
      service?.publish(run.requestId, body.after, { id, body });
      return true;
    }),
    settle: id => transaction(() => settle(db, id, scope))
  };
}
