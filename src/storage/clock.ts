import {
  ValidationError, type AutonomyBudgetStatus, type HttpCacheEntry, type PendingDeliveryRecord,
  type PrClockStorePort, type PrObservationRecord, type PrWatchRecord, type WakeTimerRecord,
} from '../shared/index.js';
import { clean, json, limit, one, rows, type Database } from './database.js';

export function clockStore(db: Database): Omit<PrClockStorePort, 'appendAuditLog'> {
  return {
    upsertPrWatch: input => db.write(c => one<PrWatchRecord>(c, `INSERT INTO pr_watches
      (session_id,github_repo_id,repo_full_name,pr_number,mode,actor_user_id,next_poll_at,max_causal_autonomy_budget,active)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(session_id,pr_number) DO UPDATE SET
      repo_full_name=excluded.repo_full_name,mode=excluded.mode,actor_user_id=excluded.actor_user_id,
      next_poll_at=excluded.next_poll_at,max_causal_autonomy_budget=excluded.max_causal_autonomy_budget,
      active=excluded.active,updated_at=now() RETURNING *`,
    [input.sessionId, input.githubRepoId, clean(input.repoFullName), input.prNumber, input.mode, input.actorUserId,
      input.nextPollAt, input.maxCausalAutonomyBudget ?? 0, input.active ?? true])),
    listDuePrWatches: (now, count) => db.read(c => rows<PrWatchRecord>(c,
      'SELECT * FROM pr_watches WHERE active AND next_poll_at<=$1 ORDER BY next_poll_at LIMIT $2', [now, limit(count)])),
    recordPrObservation: input => db.write(c => one<PrObservationRecord>(c,
      `INSERT INTO pr_observations(watch_id,session_id,readiness_state,head_sha,summary,observed_at)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [input.watchId, input.sessionId, input.readinessState, input.headSha, clean(input.summary), input.observedAt])),
    enqueueDelivery: input => db.write(c => one<PendingDeliveryRecord>(c, `INSERT INTO pending_session_deliveries AS d
      (delivery_key,session_id,watch_id,actor_user_id,kind,payload,next_retry_at) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(delivery_key) DO UPDATE SET updated_at=d.updated_at WHERE
      (d.session_id,d.watch_id,d.actor_user_id,d.kind,d.payload) IS NOT DISTINCT FROM
      (excluded.session_id,excluded.watch_id,excluded.actor_user_id,excluded.kind,excluded.payload) RETURNING *`,
    [input.deliveryKey, input.sessionId, input.watchId, input.actorUserId, input.kind, json(input.payload), input.nextRetryAt])),
    claimDueDeliveries: (now, count) => db.write(c => rows<PendingDeliveryRecord>(c, `UPDATE pending_session_deliveries
      SET attempts=attempts+1,next_retry_at=$1::timestamptz+interval '1 minute',updated_at=now()
      WHERE delivery_id IN (SELECT delivery_id FROM pending_session_deliveries
        WHERE status IN ('pending','failed') AND next_retry_at<=$1 ORDER BY next_retry_at LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING *`, [now, limit(count)])),
    markDeliveryResult: (id, result) => db.write(async c => {
      const updated = await c.query(`UPDATE pending_session_deliveries SET status=$2,
        next_retry_at=coalesce($3,next_retry_at),last_error=$4,updated_at=now()
        WHERE delivery_id=$1 AND status IN ('pending','failed')`,
      [id, result.status, result.nextRetryAt, result.lastError && clean(result.lastError)]);
      if (!updated.rowCount) throw new ValidationError('Delivery unavailable');
    }),
    scheduleWakeTimer: input => db.write(c => one<WakeTimerRecord>(c,
      'INSERT INTO wake_timers(session_id,actor_user_id,run_at,reason) VALUES($1,$2,$3,$4) RETURNING *',
      [input.sessionId, input.actorUserId, input.runAt, clean(input.reason)])),
    claimDueWakeTimers: (now, count) => db.write(c => rows<WakeTimerRecord>(c, `UPDATE wake_timers SET fired_at=$1
      WHERE timer_id IN (SELECT timer_id FROM wake_timers WHERE fired_at IS NULL AND run_at<=$1
        ORDER BY run_at LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING *`, [now, limit(count)])),
    getHttpCacheEntry: key => db.read(async c =>
      (await rows<HttpCacheEntry>(c, 'SELECT * FROM github_http_cache WHERE cache_key=$1', [key]))[0] ?? null),
    putHttpCacheEntry: entry => db.write(async c => {
      await c.query(`INSERT INTO github_http_cache(cache_key,etag,payload_json) VALUES($1,$2,$3)
        ON CONFLICT(cache_key) DO UPDATE SET etag=excluded.etag,payload_json=excluded.payload_json,updated_at=now()`,
      [entry.cacheKey, clean(entry.etag), json(entry.payloadJson)]);
    }),
    readAutonomyBudget: id => db.read(c => one<AutonomyBudgetStatus>(c, `SELECT session_id,consumed,
      coalesce(budget_limit,0) AS "limit",greatest(budget_limit-consumed,0) AS remaining FROM sessions WHERE session_id=$1`, [id])),
  };
}
