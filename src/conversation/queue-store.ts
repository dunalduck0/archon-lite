import { randomUUID } from 'node:crypto';
import { validTranscriptText, type Writer } from './snapshot-store.ts';
import type { TurnOutcome } from './workspace-store.ts';

type RunState = 'queued' | 'running' | 'stopping' | 'stopped' | 'interrupted' | 'complete' | 'failed';
export type RunStatus = {
  runId: string;
  predecessorId: string | null;
  state: RunState;
  unknownSend: boolean;
};
export type QueueSummary = { waiting: number; active: 'running' | 'stopping' | null; blocked: boolean };
type Attempt = RunStatus & { sessionId: string; position: number; author: string; prompt: string; fence: string | null; sendIntent: boolean };
export type ExecutionFence = Readonly<{ runId: string; fence: string }>;
export type ExecutionRight = Readonly<RunStatus & ExecutionFence & { sessionId: string; position: number; author: string; prompt: string }>;
type Execution = {
  runId: string | null; fence: string | null; blocked: boolean;
  retirement_epoch: string | null; retirement_clean: boolean;
};
type SessionLookup = (actor: string, id: string) => Promise<{ claimant: string } | undefined>;

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function validRunId(id: string) {
  return /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

// Projection for admitted/readable attempts. Never expose the execution fence.
export const runProjection = `a.id::text AS "runId", a.predecessor_id::text AS "predecessorId", a.state,
  (a.send_intent AND a.state IN ('stopping', 'stopped', 'interrupted')) AS "unknownSend"`;
const attempts = `SELECT ${runProjection}, a.session_id AS "sessionId", a.position, a.author, t.prompt, a.fence,
  a.send_intent AS "sendIntent" FROM public.c4_attempt a
  JOIN public.c4_turn t ON (t.session_id, t.position) = (a.session_id, a.position)`;
const status = ({ runId, predecessorId, state, unknownSend }: RunStatus): RunStatus =>
  ({ runId, predecessorId, state, unknownSend });

// All access goes through the workspace's serialized, lock-owning transaction.
export function workspaceQueue(writer: Writer, run: <T>(action: () => Promise<T>) => Promise<T>, session: SessionLookup) {
  let ownedFence: string | undefined;
  let ownedEpoch: string | undefined;
  const attempt = async (where: string, values: string[] = []) =>
    (await writer.query<Attempt>(`${attempts} ${where}`, values)).rows[0];
  const execution = async () => (await writer.query<Execution>(`SELECT attempt_id::text AS "runId", fence, blocked,
    retirement_epoch, retirement_clean
    FROM public.c4_execution WHERE workspace_id = 1`)).rows[0];
  const isBlocked = (e: Execution) => e.blocked || (e.fence !== null && e.fence !== ownedFence) ||
    (e.retirement_epoch !== null && e.retirement_epoch !== ownedEpoch);
  const current = async (right: ExecutionFence, state?: RunState) => {
    const e = await execution();
    if (isBlocked(e) || e.fence !== ownedFence || e.fence !== right.fence || e.runId !== right.runId) return undefined;
    const active = await attempt('WHERE a.id = $1 AND a.fence = $2', [right.runId, right.fence]);
    return active && (state === undefined || active.state === state) ? active : undefined;
  };
  async function newWork(id: string, bound: boolean, dispatchable: boolean) {
    if (!dispatchable || isBlocked(await execution())) return 'execution_blocked' as const;
    if (!bound) return 'model_unavailable' as const;
    const { rows: [capacity] } = await writer.query<{ full: boolean }>(`SELECT count(*) >= 32
      OR count(*) FILTER (WHERE session_id = $1) >= 8 AS full FROM public.c4_attempt WHERE state = 'queued'`, [id]);
    return capacity.full ? 'queue_full' as const : undefined;
  }
  async function append(actor: string, id: string, prompt: string, requestId: string | null, predecessorId: string | null) {
    const { rows: [queued] } = await writer.query<RunStatus>(`WITH turn AS (
      INSERT INTO public.c4_turn (workspace_id, session_id, position, author, prompt, status)
      SELECT 1, $1, coalesce(max(position), 0) + 1, $2, $3, 'pending'
      FROM public.c4_turn WHERE session_id = $1 RETURNING session_id, position, author
    )
    INSERT INTO public.c4_attempt AS a (session_id, position, author, request_id, predecessor_id, state)
    SELECT session_id, position, author, $4, $5, 'queued' FROM turn RETURNING ${runProjection}`,
    [id, actor, prompt, requestId, predecessorId]);
    return queued;
  }
  async function terminal(active: Attempt, state: 'complete' | 'failed' | 'stopped' | 'interrupted', outcome: TurnOutcome) {
    const complete = 'reply' in outcome;
    await writer.query(`UPDATE public.c4_turn t SET status = $2, reply = $3, failure = $4, context_lost = $5
      FROM public.c4_attempt a WHERE a.id = $1 AND (t.session_id, t.position) = (a.session_id, a.position)`,
    [active.runId, complete ? 'complete' : 'failed', complete ? outcome.reply : null,
      complete ? null : outcome.failure, complete ? null : outcome.contextLost]);
    const { rows: [settled] } = await writer.query<RunStatus>(
      `UPDATE public.c4_attempt a SET state = $2 WHERE id = $1 RETURNING ${runProjection}`, [active.runId, state]);
    return settled;
  }
  async function release(active: Attempt) {
    const result = await writer.query(`UPDATE public.c4_execution SET attempt_id = NULL, fence = NULL, blocked = false
      WHERE workspace_id = 1 AND (attempt_id, fence) = ($1, $2)`, [active.runId, active.fence]);
    if (result.rowCount !== 1) throw new Error('Inconsistent workspace execution');
    ownedFence = undefined;
    return true;
  }
  const retired = { failure: 'interrupted', contextLost: true } as const;
  async function finalizeInherited(expected: ExecutionFence) {
    const active = await attempt('WHERE a.id = $1 AND a.fence = $2', [expected.runId, expected.fence]);
    if (!active || (active.state !== 'running' && active.state !== 'stopping')) return false;
    await terminal(active, active.state === 'stopping' ? 'stopped' : 'interrupted', retired);
    return release(active);
  }

  return {
    inheritedFence: (fence: string | null) => fence !== null && fence !== ownedFence,
    startDispatcher(fresh: boolean, confirmation?: string) {
      return run(async () => {
        const e = await execution();
        // A fresh schema has never granted an execution right; a clean shutdown
        // records positive retirement independently of the active attempt slot.
        const safe = e.retirement_epoch === null && !e.blocked && e.fence === null && (fresh || e.retirement_clean);
        const confirmed = e.retirement_epoch !== null && confirmation === e.retirement_epoch;
        if (!safe && !confirmed) {
          await writer.query(`UPDATE public.c4_execution SET blocked = true, retirement_clean = false,
            retirement_epoch = coalesce(retirement_epoch, $1) WHERE workspace_id = 1`, [randomUUID()]);
        }
        if (confirmation !== undefined && !confirmed) return 'stale' as const;
        if (!safe && !confirmed) return 'blocked' as const;
        if (e.runId !== null && e.fence !== null && !await finalizeInherited({ runId: e.runId, fence: e.fence })) {
          throw new Error('Inconsistent workspace execution');
        }
        // Consume the exact predecessor token and journal this lifetime before
        // opening any context, even if the queue and active slot are both empty.
        ownedEpoch = randomUUID();
        await writer.query(`UPDATE public.c4_execution SET blocked = false, retirement_clean = false,
          retirement_epoch = $1 WHERE workspace_id = 1`, [ownedEpoch]);
        return 'ready' as const;
      });
    },
    finishDispatcher() {
      return run(async () => {
        const result = await writer.query(`UPDATE public.c4_execution SET retirement_epoch = NULL, retirement_clean = true
          WHERE workspace_id = 1 AND retirement_epoch = $1 AND attempt_id IS NULL AND NOT blocked`, [ownedEpoch]);
        if (result.rowCount !== 1) throw new Error('Workspace retirement unconfirmed');
      });
    },
    submit(actor: string, id: string, requestId: string, input: string, bound: boolean, dispatchable = true) {
      return run(async () => {
        const member = await session(actor, id);
        if (!member) return 'forbidden' as const;
        if (!uuidV4.test(requestId) || !validTranscriptText(input)) return 'invalid_input' as const;
        const prompt = input.trim();
        const existing = await attempt('WHERE a.session_id = $1 AND a.author = $2 AND a.request_id = $3', [id, actor, requestId]);
        if (existing) return existing.prompt === prompt ? status(existing) : 'request_conflict' as const;
        if (member.claimant !== actor) return 'wrong_claimant' as const;
        return await newWork(id, bound, dispatchable) ?? await append(actor, id, prompt, requestId, null);
      });
    },
    takeNext() {
      return run(async (): Promise<ExecutionRight | undefined> => {
        const e = await execution();
        if (isBlocked(e) || e.runId !== null) return undefined;
        const next = await attempt("WHERE a.state = 'queued' ORDER BY a.id LIMIT 1");
        if (!next) return undefined;
        const fence = randomUUID();
        await writer.query("UPDATE public.c4_attempt SET state = 'running', fence = $2 WHERE id = $1", [next.runId, fence]);
        await writer.query(`UPDATE public.c4_execution SET attempt_id = $1, fence = $2, retirement_clean = false
          WHERE workspace_id = 1`, [next.runId, fence]);
        ownedFence = fence;
        return { ...status(next), state: 'running', author: next.author, sessionId: next.sessionId,
          position: next.position, prompt: next.prompt, fence };
      });
    },
    recordIntent(right: ExecutionFence) {
      return run(async () => {
        const active = await current(right, 'running');
        if (!active || active.sendIntent) return false;
        await writer.query('UPDATE public.c4_attempt SET send_intent = true WHERE id = $1', [active.runId]);
        return true;
      });
    },
    stop(actor: string, id: string, runId: string) {
      return run(async () => {
        if (!await session(actor, id)) return 'forbidden' as const;
        if (!validRunId(runId)) return 'invalid_input' as const;
        const found = await attempt('WHERE a.session_id = $1 AND a.author = $2 AND a.id = $3', [id, actor, runId]);
        if (!found) return 'not_found' as const;
        if (found.state === 'stopping' || found.state === 'stopped') return status(found);
        if (found.state === 'queued') return terminal(found, 'stopped', retired);
        if (found.state !== 'running') return 'not_stoppable' as const;
        if (!await current({ runId, fence: found.fence ?? '' }, 'running')) return 'execution_blocked' as const;
        const { rows: [stopping] } = await writer.query<RunStatus>(
          `UPDATE public.c4_attempt a SET state = 'stopping' WHERE id = $1 RETURNING ${runProjection}`, [runId]);
        return stopping;
      });
    },
    // The caller retains the active slot until any required retirement is confirmed.
    settle(right: ExecutionFence, outcome: TurnOutcome) {
      return run(async () => {
        const active = await current(right, 'running');
        if (!active) return false;
        if ('reply' in outcome) {
          if (!active.sendIntent || !validTranscriptText(outcome.reply)) return false;
          await terminal(active, 'complete', outcome);
        } else {
          const interrupted = active.sendIntent || outcome.failure === 'interrupted';
          await terminal(active, interrupted ? 'interrupted' : 'failed',
            { ...outcome, contextLost: interrupted || outcome.failure !== 'model_unavailable' || outcome.contextLost });
        }
        return release(active);
      });
    },
    // Called only after positive local retirement, not merely after aborting.
    finishStop(right: ExecutionFence) {
      return run(async () => {
        const active = await current(right, 'stopping');
        if (!active) return false;
        await terminal(active, 'stopped', retired);
        return release(active);
      });
    },
    resume(actor: string, id: string, runId: string, confirmed: boolean, bound: boolean, dispatchable = true) {
      return run(async () => {
        if (!await session(actor, id)) return 'forbidden' as const;
        if (!confirmed || !validRunId(runId)) return 'invalid_input' as const;
        const source = await attempt('WHERE a.session_id = $1 AND a.author = $2 AND a.id = $3', [id, actor, runId]);
        if (!source) return 'not_found' as const;
        if (source.state !== 'stopped' && source.state !== 'interrupted') return 'not_resumable' as const;
        const successor = await attempt('WHERE a.predecessor_id = $1', [runId]);
        if (successor) return status(successor);
        return await newWork(id, bound, dispatchable) ?? await append(actor, id, source.prompt, null, runId);
      });
    },
    block(right: ExecutionFence) {
      return run(async () => {
        if (!await current(right)) return false;
        await writer.query('UPDATE public.c4_execution SET blocked = true WHERE workspace_id = 1');
        return true;
      });
    },
    blockIdle() {
      return run(async () => {
        await writer.query(`UPDATE public.c4_execution SET blocked = true, retirement_clean = false
          WHERE workspace_id = 1 AND attempt_id IS NULL`);
      });
    },
    // Internal recovery data, never part of member-facing reads.
    recoveryState() {
      return run(async (): Promise<ExecutionFence | undefined> => {
        const { runId, fence } = await execution();
        return runId !== null && fence !== null && fence !== ownedFence ? { runId, fence } : undefined;
      });
    },
    // Only the recovery caller can establish positive predecessor retirement.
    // Neither opening the store nor having the right fence establishes proof.
    recoverRetired(expected: ExecutionFence, retirementConfirmed: boolean) {
      return run(async () => {
        const e = await execution();
        if (!retirementConfirmed || e.retirement_epoch !== null || e.fence === ownedFence ||
            e.fence !== expected.fence || e.runId !== expected.runId) return false;
        return finalizeInherited(expected);
      });
    },
  };
}
