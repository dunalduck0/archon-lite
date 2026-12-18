import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  UnauthorizedError, parseGithubRepoId, parseGithubUserId, parsePrReadinessState, parseSessionId,
  type GithubUserId,
} from '../shared/index.js';
import type { PendingDeliveryRecord, PrClockStorePort, PrWatchRecord, WakeTimerRecord } from './ports/pr-clock-store-port.js';
import type { SessionStorePort } from './ports/session-store-port.js';
import { integer, type Lease } from './lease.js';
import { budgetCeiling, date, invalid, key, limit, lockSession, redactedJson, redactedText, storedKey } from './sessions.js';

const watchFields = `watch_id AS "watchId",session_id AS "sessionId",github_repo_id::float8 AS "githubRepoId",
  repo_full_name AS "repoFullName",pr_number AS "prNumber",mode,actor_user_id::float8 AS "actorUserId",
  next_poll_at AS "nextPollAt",max_causal_autonomy_budget AS "maxCausalAutonomyBudget",active,
  created_at AS "createdAt",updated_at AS "updatedAt"`;
type Watch = Omit<PrWatchRecord, 'nextPollAt' | 'createdAt' | 'updatedAt'> & {
  nextPollAt: Date; createdAt: Date; updatedAt: Date;
};
function watch(row: Watch): PrWatchRecord {
  return { ...row, nextPollAt: row.nextPollAt.toISOString(), createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString() };
}

const deliveryFields = `delivery_id AS "deliveryId",delivery_key AS "deliveryKey",session_id AS "sessionId",
  watch_id AS "watchId",actor_user_id::float8 AS "actorUserId",kind,payload,status,attempts,
  next_retry_at AS "nextRetryAt",last_error AS "lastError",created_at AS "createdAt",updated_at AS "updatedAt"`;
type Delivery = Omit<PendingDeliveryRecord, 'nextRetryAt' | 'createdAt' | 'updatedAt'> & {
  nextRetryAt: Date; createdAt: Date; updatedAt: Date;
};
function delivery(row: Delivery): PendingDeliveryRecord {
  const { watchId, lastError, ...record } = row;
  return { ...record, ...(watchId ? { watchId } : {}), ...(lastError ? { lastError } : {}),
    nextRetryAt: row.nextRetryAt.toISOString(), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

const timerFields = `timer_id AS "timerId",session_id AS "sessionId",actor_user_id::float8 AS "actorUserId",
  run_at AS "runAt",reason,fired_at AS "firedAt",created_at AS "createdAt"`;
type Timer = Omit<WakeTimerRecord, 'runAt' | 'firedAt' | 'createdAt'> & {
  runAt: Date; firedAt: Date | null; createdAt: Date;
};
function timer(row: Timer): WakeTimerRecord {
  return { ...row, runAt: row.runAt.toISOString(), firedAt: row.firedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString() };
}

export function clockStore(lease: Lease, appendAuditLog: SessionStorePort['appendAuditLog'],
  principal?: { actor: GithubUserId; authEpoch: number }): PrClockStorePort {
  const { transaction } = lease;
  async function cacheScope(client: PoolClient, cacheKey: string) {
    if (!principal || !(await client.query(`SELECT FROM public.system_state WHERE singleton AND auth_epoch=$1`,
      [integer(principal.authEpoch)])).rowCount) throw new UnauthorizedError('Current cache principal required.');
    const actor = parseGithubUserId(principal.actor);
    const digest = createHash('sha256').update(JSON.stringify([actor, principal.authEpoch, key(cacheKey)])).digest('hex');
    return { actor, digest };
  }
  return {
    appendAuditLog,
    upsertPrWatch: request => transaction(async client => {
      const input = { ...request };
      if (!['notify_only','autonomous_repair'].includes(input.mode)) invalid();
      await lockSession(client, input.sessionId);
      const result = await client.query<Watch>(`INSERT INTO public.pr_watches(session_id,github_repo_id,
        repo_full_name,pr_number,mode,actor_user_id,next_poll_at,max_causal_autonomy_budget,active)
        SELECT session_id,github_repo_id,$3,$4,$5,$6,$7,$8,$9 FROM public.sessions
        WHERE session_id=$1 AND github_repo_id=$2 AND repo_full_name=$3
        ON CONFLICT(session_id,github_repo_id,pr_number) DO UPDATE SET
          mode=excluded.mode,actor_user_id=excluded.actor_user_id,next_poll_at=excluded.next_poll_at,
          max_causal_autonomy_budget=excluded.max_causal_autonomy_budget,active=excluded.active,updated_at=now()
        RETURNING ${watchFields}`, [parseSessionId(input.sessionId), parseGithubRepoId(input.githubRepoId),
        storedKey(input.repoFullName), limit(input.prNumber, 2147483647), input.mode, parseGithubUserId(input.actorUserId),
        date(input.nextPollAt), integer(input.maxCausalAutonomyBudget ?? 0), input.active ?? true]);
      return watch(result.rows[0] ?? invalid());
    }),
    listDuePrWatches: (now, count) => transaction(async client => {
      const result = await client.query<Watch>(`SELECT ${watchFields} FROM public.pr_watches
        WHERE active AND next_poll_at<=$1 ORDER BY next_poll_at,watch_id LIMIT $2`, [date(now), limit(count)]);
      return result.rows.map(watch);
    }),
    recordPrObservation: input => transaction(async client => {
      const observation = { watchId: key(input.watchId), sessionId: parseSessionId(input.sessionId),
        readinessState: parsePrReadinessState(input.readinessState), headSha: storedKey(input.headSha),
        summary: redactedText(input.summary, 8192), observedAt: date(input.observedAt) };
      const result = await client.query<{ observation_id: string }>(`INSERT INTO public.pr_observations
        (watch_id,session_id,readiness_state,head_sha,summary,observed_at)
        SELECT watch_id,session_id,$3,$4,$5,$6 FROM public.pr_watches WHERE watch_id=$1 AND session_id=$2
        RETURNING observation_id`, [observation.watchId, observation.sessionId, observation.readinessState,
        observation.headSha, observation.summary, observation.observedAt]);
      return { ...observation, observationId: (result.rows[0] ?? invalid()).observation_id };
    }),
    enqueueDelivery: input => transaction(async client => {
      if (!['pr_notification','autonomous_repair','wake_timer'].includes(input.kind)) invalid();
      const result = await client.query<Delivery>(`INSERT INTO public.pending_session_deliveries AS d
        (delivery_key,session_id,watch_id,actor_user_id,kind,payload,status,next_retry_at)
        SELECT $1,$2,$3,$4,$5,$6,'pending',$7 WHERE ($3::uuid IS NULL AND $5='wake_timer') OR
          EXISTS(SELECT FROM public.pr_watches WHERE session_id=$2 AND watch_id=$3 AND actor_user_id=$4 AND active)
        ON CONFLICT(delivery_key) DO UPDATE SET delivery_key=excluded.delivery_key
        WHERE (d.session_id,d.actor_user_id,d.kind,d.payload) =
          (excluded.session_id,excluded.actor_user_id,excluded.kind,excluded.payload)
          AND d.watch_id IS NOT DISTINCT FROM excluded.watch_id RETURNING ${deliveryFields}`,
      [storedKey(input.deliveryKey), parseSessionId(input.sessionId), input.watchId, parseGithubUserId(input.actorUserId),
        input.kind, redactedJson(input.payload), date(input.nextRetryAt)]);
      return delivery(result.rows[0] ?? invalid());
    }),
    claimDueDeliveries: (now, count) => transaction(async client => {
      const result = await client.query<Delivery>(`UPDATE public.pending_session_deliveries
        SET attempts=attempts+1,status='pending',next_retry_at=$1::timestamptz+interval '1 minute',updated_at=now()
        WHERE delivery_id IN (SELECT delivery_id FROM public.pending_session_deliveries
          WHERE status IN ('pending','failed') AND next_retry_at<=$1
          ORDER BY next_retry_at,delivery_id LIMIT $2 FOR UPDATE SKIP LOCKED)
        RETURNING ${deliveryFields}`, [date(now), limit(count)]);
      return result.rows.map(delivery);
    }),
    markDeliveryResult: (id, result) => transaction(async client => {
      if (!['pending','failed','delivered','dead_letter'].includes(result.status)) invalid();
      const changed = await client.query(`UPDATE public.pending_session_deliveries SET status=$2,
        next_retry_at=coalesce($3,next_retry_at),last_error=$4,updated_at=now()
        WHERE delivery_id=$1 AND status='pending' AND attempts=$5`,
      [key(id), result.status, result.nextRetryAt && date(result.nextRetryAt),
        result.lastError && redactedText(result.lastError, 2048), limit(result.attempt, 2147483647)]);
      if (!changed.rowCount) invalid();
    }),
    scheduleWakeTimer: input => transaction(async client => {
      const result = await client.query<Timer>(`INSERT INTO public.wake_timers(session_id,actor_user_id,run_at,reason)
        VALUES ($1,$2,$3,$4) RETURNING ${timerFields}`, [parseSessionId(input.sessionId),
        parseGithubUserId(input.actorUserId), date(input.runAt), redactedText(input.reason, 2048)]);
      return timer(result.rows[0] ?? invalid());
    }),
    claimDueWakeTimers: (now, count) => transaction(async client => {
      // Claim and enqueue together so a crash after firing cannot lose the wake.
      const result = await client.query<Timer>(`WITH fired AS (UPDATE public.wake_timers SET fired_at=$1
        WHERE timer_id IN (SELECT timer_id FROM public.wake_timers WHERE fired_at IS NULL AND run_at<=$1
          ORDER BY run_at,timer_id LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING *),
        queued AS (INSERT INTO public.pending_session_deliveries
          (delivery_key,session_id,actor_user_id,kind,payload,status,next_retry_at)
          SELECT 'wake:'||timer_id,session_id,actor_user_id,'wake_timer',
            jsonb_build_object('timerId',timer_id,'reason',reason),'pending',$1 FROM fired)
        SELECT ${timerFields} FROM fired`, [date(now), limit(count)]);
      return result.rows.map(timer);
    }),
    getHttpCacheEntry: cacheKey => transaction(async client => {
      const { actor, digest } = await cacheScope(client, cacheKey);
      const result = await client.query<{ etag: string; payload_json: unknown; updated_at: Date }>(
        `SELECT etag,payload_json,updated_at FROM public.github_http_cache WHERE cache_key=$1 AND actor_user_id=$2`,
        [digest, actor]);
      const row = result.rows[0];
      return row ? { cacheKey, etag: row.etag, payloadJson: row.payload_json, updatedAt: row.updated_at.toISOString() } : null;
    }),
    putHttpCacheEntry: entry => transaction(async client => {
      const { actor, digest } = await cacheScope(client, entry.cacheKey);
      const result = await client.query(`INSERT INTO public.github_http_cache AS c(cache_key,actor_user_id,etag,payload_json)
        VALUES ($1,$2,$3,$4) ON CONFLICT(cache_key) DO UPDATE SET etag=excluded.etag,
          payload_json=excluded.payload_json,updated_at=now() WHERE c.actor_user_id=excluded.actor_user_id`,
      [digest, actor, storedKey(entry.etag), redactedJson(entry.payloadJson)]);
      if (!result.rowCount) invalid();
    }),
    readAutonomyBudget: sessionId => transaction(async client => {
      const result = await client.query<{ consumed: number; maximum: number }>(`SELECT autonomy_consumed AS consumed,
        ${budgetCeiling} AS maximum FROM public.sessions s WHERE session_id=$1`,
      [parseSessionId(sessionId)]);
      const { consumed, maximum } = result.rows[0] ?? invalid();
      return { sessionId, consumed, limit: maximum, remaining: Math.max(0, maximum - consumed) };
    }),
  } satisfies PrClockStorePort;
}
