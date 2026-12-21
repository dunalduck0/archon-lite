import { randomBytes } from 'node:crypto';
import type { Writer } from '../conversation/snapshot-store.ts';
import type { openOAuthGrantStore } from '../conversation/oauth-grant-store.ts';
import { dispatchFence, dispatchInstalled, dispatchRows, requireDispatchDiagnostics } from './oauth-pending-install.ts';

export const fixedValidationContent = 'copilot-validation-v1';

// The provision command owns this transaction. Never initialize on runtime open.
export async function installOAuthValidationSchema(writer: Writer) {
  await writer.query(`CREATE TABLE public.c4_oauth_validation (
    ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL CHECK (account_id BETWEEN 1 AND 9007199254740991),
    request_id uuid NOT NULL,
    session_id text NOT NULL REFERENCES public.c4_session(id),
    generation uuid NOT NULL,
    repository_id bigint NOT NULL CHECK (repository_id BETWEEN 1 AND 9007199254740991),
    repository text NOT NULL CHECK (length(repository) BETWEEN 1 AND 128),
    content text NOT NULL CHECK (content = '${fixedValidationContent}'),
    state text NOT NULL CHECK (state IN ('queued', 'send_intent', 'complete', 'failed', 'retirement_unconfirmed')),
    UNIQUE (account_id, request_id)
  ); CREATE UNIQUE INDEX c4_one_oauth_validation_fence ON public.c4_oauth_validation ((true))
    WHERE state IN ('send_intent', 'retirement_unconfirmed')`);
}

type Request = { accountId: number; requestId: string; sessionId: string; content: string };
type Binding = Request & { generation: string; repositoryId: number; repository: string };
type Status = { status: 'queued' | 'send_unconfirmed' | 'complete' | 'failed' | 'blocked' };
type Transaction = Parameters<Awaited<ReturnType<typeof openOAuthGrantStore>>['validationTransaction']>[0];
type Query = Writer['query'];
const unavailable = () => new Error('Private OAuth storage unavailable');
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const uuid = (id: string) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const validSession = (id: string) => typeof id === 'string' && /^[A-Za-z0-9_-]{24}$/.test(id);
const validOrdinal = (id: string) => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id);
const validRequest = (value: Request) => validId(value.accountId) && validSession(value.sessionId) &&
  uuid(value.requestId) && typeof value.content === 'string' && /^[!-~]{1,64}$/.test(value.content);
const table = 'public.c4_oauth_validation';
const fenced = `state IN ('send_intent', 'retirement_unconfirmed')`;

function project(state: unknown): Status {
  switch (state) {
    case 'queued': case 'complete': case 'failed': return { status: state };
    case 'send_intent': return { status: 'send_unconfirmed' };
    case 'retirement_unconfirmed': return { status: 'blocked' };
    default: throw unavailable();
  }
}

// Browser/roster/provider authority belongs to composition. Recheck durable
// Session membership inside the same snapshot used for admission or lookup.
async function member(query: Query, accountId: number, sessionId: string, lock = false) {
  const { rows } = await query<{ allowed: boolean }>(`SELECT EXISTS (
    SELECT FROM public.c4_session s JOIN public.c4_membership m USING (workspace_id)
    WHERE s.workspace_id = 1 AND s.id = $1 AND m.actor = $2 ${lock ? 'FOR SHARE OF s, m' : ''}
  ) AS allowed`, [sessionId, `github-${accountId}`]);
  return rows[0]?.allowed === true;
}

async function lookup(query: Query, request: Request) {
  const { rows } = await query<{ session_id: string; content: string; state: unknown }>(`SELECT session_id, content, state
    FROM ${table} WHERE account_id = $1 AND request_id = $2`, [request.accountId, request.requestId]);
  const row = rows[0];
  if (!row) return 'missing' as const;
  return row.session_id === request.sessionId && row.content === request.content ? project(row.state) : 'conflict' as const;
}

type DispatchRow = { ordinal: string; account_id: string; session_id: string; generation: string;
  repository_id: string; repository: string; content: string };

// No connection, background dispatch, browser state, or model capability here.
export function createOAuthValidationStore(owner: Pick<Awaited<ReturnType<typeof openOAuthGrantStore>>, 'validationTransaction'>) {
  function run<T>(action: (transaction: Parameters<Transaction>[0]) => Promise<T>) {
    return owner.validationTransaction(async tx => {
      const { rows } = await tx.query<{ durable: boolean }>(`SELECT EXISTS (
        SELECT FROM pg_class WHERE oid = to_regclass('${table}') AND relkind = 'r'
          AND relpersistence = 'p' AND NOT relrowsecurity
      ) AND EXISTS (
        SELECT FROM pg_index WHERE indexrelid = to_regclass('public.c4_one_oauth_validation_fence')
          AND indrelid = to_regclass('${table}') AND indisunique AND indisvalid
      ) AS durable`);
      if (rows[0]?.durable !== true) throw unavailable();
      return action(tx);
    });
  }

  return {
    pendingReady() {
      return run(async ({ query }) => {
        if (!await dispatchInstalled(query)) return false;
        const { rows } = await query<{ ready: boolean }>(`SELECT EXISTS (
          SELECT FROM ${dispatchRows} d JOIN public.c4_oauth_pending p USING (ordinal)
          WHERE d.phase = 'eligible' AND p.state = 'pending') AS ready`);
        return rows[0]?.ready === true;
      });
    },
    clearToStart() {
      return run(async ({ query }) => {
        const installed = await dispatchInstalled(query);
        const { rows } = await query<{ clear: boolean }>(
          `SELECT NOT EXISTS (SELECT FROM ${table} WHERE ${fenced})${installed
            ? ` AND NOT EXISTS (SELECT FROM ${dispatchRows} WHERE ${dispatchFence})` : ''} AS clear`);
        const clear = rows[0]?.clear;
        if (typeof clear !== 'boolean') throw unavailable();
        return clear;
      });
    },
    async claimPending() {
      const attemptId = randomBytes(16).toString('hex');
      const claim = await run(async ({ query }) => {
        if (!await dispatchInstalled(query)) return;
        await requireDispatchDiagnostics(query);
        const { rows: [row] } = await query<DispatchRow>(`SELECT p.ordinal, p.account_id, p.session_id,
          d.generation, p.repository_id, p.repository, p.content
          FROM ${dispatchRows} d JOIN public.c4_oauth_pending p USING (ordinal)
          WHERE d.phase = 'eligible' AND p.state = 'pending'
            AND NOT EXISTS (SELECT FROM ${table} WHERE ${fenced})
            AND NOT EXISTS (SELECT FROM ${dispatchRows} WHERE ${dispatchFence})
          ORDER BY p.ordinal LIMIT 1 FOR UPDATE OF d, p`);
        if (!row) return;
        if ((await query(`UPDATE ${dispatchRows} SET phase = 'claimed', attempt_id = $2
          WHERE ordinal = $1 AND phase = 'eligible'`, [row.ordinal, attemptId])).rowCount !== 1) throw unavailable();
        return {
          ordinal: row.ordinal, accountId: Number(row.account_id), sessionId: row.session_id,
          generation: row.generation, repositoryId: Number(row.repository_id), repository: row.repository, content: row.content,
        };
      });
      if (!claim) return;
      const keys = [claim.ordinal, attemptId];
      const where = 'ordinal = $1 AND attempt_id = $2';
      return {
        claim,
        attemptId,
        async intent() {
          return run(async ({ query, hasGeneration }) => {
            if (!await dispatchInstalled(query) || !await member(query, claim.accountId, claim.sessionId, true) ||
                !await hasGeneration(claim.accountId, claim.generation)) return false;
            return (await query(`UPDATE ${dispatchRows} SET phase = 'send_intent'
              WHERE ${where} AND phase = 'claimed'
              AND NOT EXISTS (SELECT FROM ${table} WHERE ${fenced})`, keys)).rowCount === 1;
          });
        },
        async settle(intent: boolean, status: 'complete' | 'ambiguous' | 'refused' | 'blocked') {
          if ((status === 'complete' || status === 'ambiguous') && !intent) return false;
          return run(async ({ query }) => {
            if (!await dispatchInstalled(query)) return false;
            return (await query(`UPDATE ${dispatchRows} SET phase = $3
              WHERE ${where} AND phase = $4`, [...keys, status, intent ? 'send_intent' : 'claimed'])).rowCount === 1;
          });
        },
      };
    },
    async submit(input: Binding) {
      const binding = { ...input };
      if (!validRequest(binding) || !uuid(binding.generation) || !validId(binding.repositoryId) ||
          typeof binding.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(binding.repository) ||
          binding.repository.length > 128) return 'invalid' as const;
      return run(async ({ query, hasGeneration }) => {
        const { accountId, requestId, sessionId, content, generation, repositoryId, repository } = binding;
        if (!await member(query, accountId, sessionId, true) ||
            !await hasGeneration(accountId, generation)) return 'forbidden' as const;
        const existing = await lookup(query, binding);
        if (existing !== 'missing') return existing;
        if (content !== fixedValidationContent) return 'invalid' as const;
        const inserted = await query(`INSERT INTO ${table}
          (account_id, request_id, session_id, generation, repository_id, repository, content, state)
          VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')`,
        [accountId, requestId, sessionId, generation, repositoryId, repository, content]);
        if (inserted.rowCount !== 1) throw unavailable();
        return project('queued');
      });
    },
    async lookup(input: Request) {
      const request = { ...input };
      if (!validRequest(request)) return 'invalid' as const;
      return run(async ({ query }) => await member(query, request.accountId, request.sessionId)
        ? lookup(query, request) : 'forbidden' as const);
    },
    async status(accountId: number, sessionId: string) {
      if (!validId(accountId) || !validSession(sessionId)) return 'invalid' as const;
      return run(async ({ query }) => {
        if (!await member(query, accountId, sessionId)) return 'forbidden' as const;
        const { rows } = await query<{ state: unknown }>(`SELECT state FROM ${table} WHERE session_id = $1 ORDER BY ordinal`, [sessionId]);
        return rows.map(row => project(row.state));
      });
    },
    next() {
      return run(async ({ query }) => {
        const { rows } = await query<DispatchRow>(`SELECT ordinal, account_id, session_id, generation, repository_id, repository, content
          FROM ${table} WHERE state = 'queued' AND NOT EXISTS (SELECT FROM ${table} WHERE ${fenced})
          ORDER BY ordinal LIMIT 1`);
        const row = rows[0];
        if (row) return {
          ordinal: row.ordinal, accountId: Number(row.account_id), sessionId: row.session_id,
          generation: row.generation, repositoryId: Number(row.repository_id), repository: row.repository, content: row.content,
        };
      });
    },
    async intent(ordinal: string) {
      if (!validOrdinal(ordinal)) return undefined;
      const confirmed = await run(async ({ query, hasGeneration }) => {
        const { rows } = await query<Pick<DispatchRow, 'account_id' | 'session_id' | 'generation'>>(`SELECT account_id, session_id, generation
          FROM ${table} WHERE ordinal = $1 AND state = 'queued' AND NOT EXISTS (SELECT FROM ${table} WHERE ${fenced})`, [ordinal]);
        const row = rows[0];
        if (!row) return false;
        const accountId = Number(row.account_id);
        if (!await member(query, accountId, row.session_id, true) || !await hasGeneration(accountId, row.generation)) return false;
        return (await query(`UPDATE ${table} SET state = 'send_intent' WHERE ordinal = $1 AND state = 'queued'`, [ordinal])).rowCount === 1;
      });
      if (!confirmed) return undefined;
      // Only a confirmed intent on this writer can settle it. Restart does
      // not reconstruct this capability from a persisted possible-send row.
      return { settle({ replyReceived, retirementConfirmed }: { replyReceived: boolean; retirementConfirmed: boolean }) {
        const state = retirementConfirmed !== true ? 'retirement_unconfirmed' : replyReceived === true ? 'complete' : 'failed';
        return run(async ({ query }) => (await query(`UPDATE ${table} SET state = $2
          WHERE ordinal = $1 AND state = 'send_intent'`, [ordinal, state])).rowCount === 1);
      } };
    },
    async reject(ordinal: string) {
      if (!validOrdinal(ordinal)) return false;
      return run(async ({ query }) => (await query(`UPDATE ${table} SET state = 'failed'
        WHERE ordinal = $1 AND state = 'queued'`, [ordinal])).rowCount === 1);
    },
  };
}
