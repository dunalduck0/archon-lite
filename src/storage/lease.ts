import { Client, Pool, type ClientConfig, type PoolClient } from 'pg';
import {
  ArchonError, ConfigError, GenerationStaleError, RecoveryModeBlockedError, UnauthorizedError,
  ValidationError, parseGithubUserId, redactSensitive, type CandidateTurn, type PostgresConfig,
  type RecoveryModeState, type SessionStorePort,
} from '../shared/index.js';
import { bindCandidateTransactions, instanceLockKey, type CandidateTransactions } from './candidates.js';
import { verifiedHost, type RecoveryPaths } from './marker.js';
import { validateMigrations } from './migrations.js';

export interface LeaseOptions extends RecoveryPaths {
  readonly verifyPriorShutdown: () => Promise<boolean>;
  readonly verifyReconciliation: () => Promise<boolean>;
}

type Recovery = Pick<SessionStorePort, 'getRecoveryModeState' | 'exitRecoveryMode'>;
export interface Lease extends Recovery {
  readonly instanceEpoch: number;
  readonly lost: Promise<void>;
  readonly candidates: CandidateTransactions;
  transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  dispatch<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  reconcile<T>(work: (client: PoolClient, recovering: boolean) => Promise<T>, dispatch?: boolean): Promise<T>;
  close(): Promise<void>;
}

export function stale(): never {
  throw new GenerationStaleError('Inactive generation or instance lease.');
}

function blocked(): never {
  throw new RecoveryModeBlockedError('Recovery checks required.');
}

function failure(error: unknown): ArchonError {
  if (error instanceof ArchonError) return error;
  const code = error instanceof Error && 'code' in error &&
    (error.code === '55P03' || error.code === '57014') ? ` (${error.code})` : '';
  return new ConfigError(`Storage transaction failed${code}.`);
}

class OperationalPeer extends Client {
  constructor(options?: ClientConfig) {
    super({ ...options, password: () => { throw new ConfigError('Expected peer authentication.'); } });
    if (this.ssl) throw new ConfigError('Unexpected transport.');
  }
}

const checkPeer = `SELECT pg_backend_pid() AS pid WHERE current_user='archon_app'
  AND session_user='archon_app' AND SYSTEM_USER='peer:archon-lite' AND inet_server_addr() IS NULL
  AND current_database()='archon_lite' AND current_setting('listen_addresses')=''
  AND archon_guard.peer_policy_valid()`;
const lockHeld = `SELECT FROM pg_catalog.pg_locks WHERE pid=$1 AND locktype='advisory'
  AND granted AND mode='ExclusiveLock' AND classid=0 AND objid=$2 AND objsubid=1
  AND database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())`;
const stateColumns = `recovery_mode,instance_epoch,restore_epoch,auth_epoch,reason,updated_at`;
interface State {
  recovery_mode: boolean; instance_epoch: string; restore_epoch: string; auth_epoch: string;
  reason: string | null; updated_at: Date;
}

export function integer(value: string | number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || String(n) !== String(value)) {
    throw new ValidationError('Invalid storage counter.');
  }
  return n;
}

function project(row: State): RecoveryModeState {
  return { recoveryMode: row.recovery_mode, instanceEpoch: integer(row.instance_epoch),
    restoreEpoch: integer(row.restore_epoch), authEpoch: integer(row.auth_epoch),
    ...(row.reason ? { reason: redactSensitive(row.reason).redacted } : {}), updatedAt: row.updated_at.toISOString() };
}

async function bindHost(client: PoolClient, host: string) {
  // A different host can only take over after the restore protocol rotates the epoch.
  const bound = await client.query(`INSERT INTO public.instance_leases AS prior(host_id,restore_epoch,instance_epoch)
    SELECT $1,restore_epoch,instance_epoch FROM public.system_state WHERE singleton
    ON CONFLICT(singleton) DO UPDATE SET host_id=excluded.host_id, restore_epoch=excluded.restore_epoch,
      instance_epoch=excluded.instance_epoch,acquired_at=now(),heartbeat_at=now()
    WHERE prior.host_id=excluded.host_id OR prior.restore_epoch<excluded.restore_epoch`, [host]);
  if (bound.rowCount !== 1) blocked();
}

async function acquire(holder: PoolClient, options: LeaseOptions) {
  const peer = (await holder.query<{ pid: number }>(checkPeer)).rows[0];
  if (!peer || !(await holder.query('SELECT WHERE pg_try_advisory_lock($1::bigint)', [instanceLockKey])).rowCount) {
    throw new ConfigError('Instance lock unavailable.');
  }
  await holder.query('BEGIN');
  const host = verifiedHost(options);
  const state = (await holder.query<State>(`UPDATE public.system_state s SET
    instance_epoch=s.instance_epoch+1,updated_at=now(),
    recovery_mode=s.recovery_mode OR NOT EXISTS (SELECT FROM public.instance_leases l WHERE l.singleton
      AND l.host_id=$1 AND l.restore_epoch=s.restore_epoch AND l.instance_epoch=s.instance_epoch)
    WHERE s.singleton RETURNING ${stateColumns}`, [host])).rows[0];
  if (!state) blocked();
  const info = project(state);
  if (!info.recoveryMode && host) await bindHost(holder, host);
  await holder.query('COMMIT');
  return { pid: peer.pid, instanceEpoch: info.instanceEpoch };
}

export async function acquireInstance(input: PostgresConfig, options: LeaseOptions): Promise<Lease> {
  const config = { ...input };
  const paths = { ...options };
  // The migration reader checks the OS identity, socket tree, ACL, catalog
  // and peer policy. Its short-lived read-only transaction cannot own a lease.
  await validateMigrations(config);
  const pool = new Pool({
    Client: OperationalPeer, host: config.host, port: config.port, user: config.user, database: config.database,
    max: 7, maxUses: 1, statement_timeout: 5000, lock_timeout: 1000, connectionTimeoutMillis: 3000,
    options: '-c search_path=pg_catalog -c work_mem=4MB',
  });
  let signal: () => void;
  const lost = new Promise<void>(resolve => { signal = resolve; });
  const queued = new Set<() => void>();
  let stopped = false;
  const active = new Set<PoolClient>();
  function stop() {
    if (stopped) return;
    stopped = true;
    signal();
    for (const cancel of queued) cancel();
    for (const client of active) client.connection.stream.destroy();
  }
  pool.on('error', stop);
  const holder = await pool.connect().catch(async error => {
    await pool.end();
    throw failure(error);
  });
  holder.on('error', stop);
  holder.once('end', stop);
  holder.connection.stream.once('close', stop);
  let closing: Promise<void> | undefined;
  function close() {
    if (!closing) {
      stop();
      holder.connection.stream.destroy();
      holder.release(true);
      closing = pool.end();
    }
    return closing;
  }
  const { pid, instanceEpoch } = await acquire(holder, paths).catch(async error => {
    await close();
    throw failure(error);
  });
  const writes = bindCandidateTransactions(holder, config);

  // Candidate transactions own the connection until their commit resolves.
  // Dispatch shares that same bounded lane; Stop never waits in this queue.
  let tail = Promise.resolve();
  let pending = 0;
  async function onHolder<T>(work: () => Promise<T>): Promise<T> {
    if (stopped) stale();
    if (pending >= 17) throw new ConfigError('Instance queue full.');
    const previous = tail;
    let release: () => void = () => stale();
    tail = new Promise<void>(resolve => { release = resolve; });
    pending++;
    let timer: NodeJS.Timeout | undefined;
    let cancel: () => void = () => stale();
    const cancellation = new Promise<never>((_, reject) => {
      cancel = () => reject(new GenerationStaleError('Instance lock lost.'));
      timer = setTimeout(() => reject(new ConfigError('Instance admission expired.')), 6000);
    });
    queued.add(cancel);
    try {
      await Promise.race([previous, cancellation]);
      queued.delete(cancel);
      clearTimeout(timer);
      if (stopped) stale();
      return await work();
    } finally {
      clearTimeout(timer);
      queued.delete(cancel);
      pending--;
      void previous.then(release);
    }
  }

  async function checkLock(client: PoolClient) {
    if (stopped || !(await client.query(lockHeld, [pid, instanceLockKey])).rowCount) {
      stop();
      stale();
    }
  }

  async function run<T>(work: (client: PoolClient, state: State) => Promise<T>,
    mode: 'normal' | 'reconcile' | 'recovery' = 'normal', dedicated = false): Promise<T> {
    if (stopped) stale();
    const deadline = performance.now() + 6000;
    const client = dedicated ? holder : await pool.connect().catch(error => { throw failure(error); });
    active.add(client);
    const timeout = setTimeout(() => client.connection.stream.destroy(), deadline - performance.now());
    const disconnected = () => client.connection.stream.destroy();
    client.on('error', disconnected);
    try {
      if (stopped || performance.now() >= deadline) stale();
      await client.query('BEGIN');
      if (!dedicated && !(await client.query(checkPeer)).rowCount) blocked();
      await checkLock(client);
      const state = (await client.query<State>(`SELECT ${stateColumns} FROM public.system_state
        WHERE singleton AND instance_epoch=$1 FOR ${mode === 'recovery' ? 'UPDATE' : 'SHARE'}`, [instanceEpoch])).rows[0];
      if (!state) stale();
      if (mode === 'normal' && state.recovery_mode) blocked();
      const result = await work(client, state);
      await checkLock(client);
      if (stopped || (await client.query('COMMIT')).command !== 'COMMIT' || stopped) stale();
      return result;
    } catch (error) {
      if (dedicated && !stopped && client.getTransactionStatus() !== 'I') {
        try {
          await client.query('ROLLBACK');
        } catch {
          stop();
          stale();
        }
      }
      throw failure(error);
    } finally {
      clearTimeout(timeout);
      active.delete(client);
      client.off('error', disconnected);
      if (!dedicated) client.release(true);
    }
  }

  function getRecoveryModeState() {
    const host = verifiedHost(paths);
    return run(async (client, state) => {
      if (!state.recovery_mode && (!host || !(await client.query(`SELECT FROM public.instance_leases
        WHERE singleton AND host_id=$1 AND instance_epoch=$2 AND restore_epoch=$3`,
      [host, instanceEpoch, state.restore_epoch])).rowCount)) {
        const changed = await client.query<State>(`UPDATE public.system_state SET recovery_mode=true,
          reason='Unverified lease identity', updated_at=now() WHERE singleton RETURNING ${stateColumns}`);
        return project(changed.rows[0] ?? blocked());
      }
      return project(state);
    }, 'recovery');
  }

  async function requireTaint(turn: CandidateTurn) {
    if (turn.instanceEpoch !== instanceEpoch || stopped) stale();
    await run(async client => {
      const activeTurn = await client.query(`SELECT FROM public.session_turns t
        JOIN public.sessions s USING(session_id,generation)
        WHERE t.session_id=$1 AND t.generation=$2 AND t.actor_user_id=$3 AND t.instance_epoch=$4
          AND t.tainted AND t.finalized_at IS NULL`,
      [turn.sessionId, turn.expectedGeneration, turn.actorUserId, instanceEpoch]);
      if (!activeTurn.rowCount) stale();
    });
    if (stopped) stale();
  }

  return {
    instanceEpoch, lost, close, transaction: work => run(work),
    dispatch: work => onHolder(() => run(work, 'normal', true)),
    reconcile: (work, dispatch) => dispatch
      ? onHolder(() => run(client => work(client, false), 'normal', true))
      : run((client, state) => work(client, state.recovery_mode), 'reconcile'),
    candidates: {
      async saveCandidate(input) {
        const op = { ...input };
        await requireTaint(op);
        return onHolder(() => writes.saveCandidate(op));
      },
      async updateCandidate(input) {
        const op = { ...input, allowedRepoIds: [...input.allowedRepoIds] };
        await requireTaint(op);
        return onHolder(() => writes.updateCandidate(op));
      },
      async archiveCandidate(input) {
        const op = { ...input, allowedRepoIds: [...input.allowedRepoIds] };
        await requireTaint(op);
        return onHolder(() => writes.archiveCandidate(op));
      },
    },
    getRecoveryModeState,
    async exitRecoveryMode(actor, note, reauth) {
      const { browserSessionId, authEpoch } = reauth ?? {};
      if (typeof browserSessionId !== 'string' || !browserSessionId || !Number.isSafeInteger(authEpoch) ||
          typeof note !== 'string' || !note.trim() || note.length > 2048) blocked();
      const user = parseGithubUserId(actor);
      async function authorize(client: PoolClient, state: State) {
        const proof = await client.query(`SELECT FROM public.browser_sessions
          WHERE browser_session_id=$1 AND github_user_id=$2 AND revoked_at IS NULL
            AND expires_at>clock_timestamp() AND auth_epoch=$3 AND auth_epoch=$4 FOR SHARE`,
        [browserSessionId, user, authEpoch, state.auth_epoch]);
        if (!proof.rowCount) throw new UnauthorizedError('Current recovery authorization required.');
      }
      // Reconciliation may itself read and settle the journal. Never await
      // another storage call while holding the exclusive system_state lock.
      const host = verifiedHost(paths);
      if (!host) blocked();
      const prior = await run(async (client, state) => {
        if (!state.recovery_mode || (await client.query(`SELECT FROM public.instance_leases
          WHERE singleton AND host_id<>$1 AND restore_epoch>=$2`, [host, state.restore_epoch])).rowCount) blocked();
        await authorize(client, state);
        return state;
      }, 'reconcile');
      if (!prior.recovery_mode || await paths.verifyPriorShutdown() !== true ||
          await paths.verifyReconciliation() !== true) blocked();
      return run(async (client, state) => {
        if (!state.recovery_mode || prior.restore_epoch !== state.restore_epoch || prior.auth_epoch !== state.auth_epoch ||
            (await client.query(`SELECT WHERE EXISTS (SELECT FROM public.broker_operations
              WHERE state IN ('prepared','dispatched','uncertain')) OR EXISTS (SELECT FROM public.publish_operations
              WHERE status IN ('dispatched','uncertain'))`)).rowCount) blocked();
        if (verifiedHost(paths) !== host) blocked();
        await authorize(client, state);
        await bindHost(client, host);
        await client.query(`INSERT INTO public.audit_log(actor_user_id,action,details)
          VALUES ($1,'recovery.exit',jsonb_build_object('note',$2::text))`, [user, redactSensitive(note).redacted]);
        const result = await client.query<State>(`UPDATE public.system_state SET recovery_mode=false,
          reason=NULL,updated_at=now() WHERE singleton RETURNING ${stateColumns}`);
        return project(result.rows[0] ?? blocked());
      }, 'recovery');
    },
  };
}
