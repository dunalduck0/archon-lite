import { lstat } from 'node:fs/promises';
import type { ClientBase } from 'pg';
import {
  ConfigError, parseGithubUserId, RecoveryModeBlockedError,
  type RecoveryModeState, type SessionStorePort,
} from '../shared/index.js';
import {
  clean, lockId, one, runtimeConnections, storageError, transaction, type Database, type StorageConfig,
} from './database.js';
import { markerPath } from './maintenance.js';
import { verifySchema } from './migrations.js';

async function marked(config: StorageConfig) {
  try { await lstat(markerPath(config)); return true; }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return !(await lstat(config.stateDirectory)).isDirectory();
    }
    throw new RecoveryModeBlockedError('Restore state inaccessible');
  }
}

const readState = (c: ClientBase) => one<RecoveryModeState>(c,
  'SELECT recovery_mode,instance_epoch,restore_epoch,auth_epoch,reason,updated_at FROM system_state');

export async function acquireInstance(config: StorageConfig, onLoss: (error: RecoveryModeBlockedError) => void) {
  if (!config.hostId.trim() || !config.embeddingProfile.trim() || !config.stateDirectory.startsWith('/')) {
    throw new ConfigError('Missing host identity, embedding profile or absolute state directory');
  }
  const { lease, app, migrator, reader, writer } = runtimeConnections(config, await config.keys.getRuntimeDbCredentials());
  let closed = false;
  let lost = false;
  let active = false;
  const unavailable = () => new RecoveryModeBlockedError('Instance lease unavailable');
  function halt() {
    if (closed || lost) return;
    lost = true;
    if (active) onLoss(unavailable());
  }
  lease.on('error', halt).on('end', halt);
  for (const pool of [app, migrator, reader, writer]) pool.on('error', halt);
  async function close() {
    if (closed) return;
    closed = true;
    await Promise.all([app.end(), reader.end(), writer.end(), migrator.end(), lease.end()]);
  }
  try {
    await transaction(migrator, verifySchema);
    await transaction(reader, c => c.query('SELECT session_id FROM v_sessions LIMIT 0'));
    await transaction(writer, c => c.query('SELECT 1'));
    await lease.connect();
    const lock = await one<{ ok: boolean; pid: number }>(lease,
      'SELECT pg_try_advisory_lock($1) AS ok, pg_backend_pid() AS pid', [lockId]);
    if (!lock.ok) throw unavailable();
    const marker = await marked(config);
    const state = await transaction(app, async c => {
      const { ambiguous } = await one<{ ambiguous: boolean }>(c, `
        SELECT CASE WHEN l.singleton IS NULL THEN (s.instance_epoch<>0 OR s.restore_epoch<>0)
          ELSE l.host_id<>$1 OR l.restore_epoch<>s.restore_epoch OR l.instance_epoch<>s.instance_epoch END AS ambiguous
        FROM system_state s LEFT JOIN instance_leases l USING(singleton) FOR UPDATE OF s`, [config.hostId]);
      const blocked = marker || ambiguous;
      if (blocked) {
        await c.query('DELETE FROM browser_sessions');
        await c.query('DELETE FROM oauth_states');
      }
      await c.query(`UPDATE system_state SET instance_epoch=instance_epoch+1,
        auth_epoch=auth_epoch+CASE WHEN $1 THEN 1 ELSE 0 END,
        recovery_mode=recovery_mode OR $1,reason=CASE WHEN $1 THEN 'ambiguous restore or lease' ELSE reason END,
        embedding_profile=$2,updated_at=now()`, [blocked, config.embeddingProfile]);
      await c.query(`INSERT INTO instance_leases(host_id,restore_epoch,instance_epoch,backend_pid)
        SELECT $1,restore_epoch,instance_epoch,$2 FROM system_state ON CONFLICT(singleton) DO UPDATE SET
        host_id=excluded.host_id,restore_epoch=excluded.restore_epoch,instance_epoch=excluded.instance_epoch,
        backend_pid=excluded.backend_pid`, [config.hostId, lock.pid]);
      for (const table of ['memories', 'searchable_messages']) {
        await c.query(`UPDATE ${table} SET embedding_profile=$1,embedding=NULL,embedding_state='pending',claimed_until=NULL
          WHERE embedding_actor_user_id IS NOT NULL AND embedding_profile IS DISTINCT FROM $1`, [config.embeddingProfile]);
      }
      return readState(c);
    });
    if (lost) throw unavailable();
    active = true;
    async function fenced<T>(work: (c: ClientBase) => Promise<T>, mode: 'read' | 'write' | 'auth' | 'exit') {
      if (lost || closed) throw unavailable();
      return transaction(app, async c => {
        const { rows } = await c.query(`SELECT s.recovery_mode FROM system_state s JOIN instance_leases l USING(singleton)
          WHERE s.instance_epoch=$1 AND l.instance_epoch=$1 AND l.restore_epoch=s.restore_epoch AND l.backend_pid=$2
          AND EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND pid=$2 AND granted AND classid=0
            AND objid=$3 AND objsubid=1) FOR ${mode === 'exit' ? 'UPDATE' : 'SHARE'} OF s`,
        [state.instanceEpoch, lock.pid, lockId]);
        if (!rows.length) { halt(); throw unavailable(); }
        if (mode !== 'read' && (mode === 'write' && rows[0].recovery_mode || await marked(config))) {
          throw new RecoveryModeBlockedError('Recovery mode blocks mutations');
        }
        const value = await work(c);
        if (lost || closed) throw unavailable();
        return value;
      });
    }
    const db: Database = {
      profile: config.embeddingProfile, epoch: state.instanceEpoch,
      read: work => fenced(work, 'read'), write: work => fenced(work, 'write'), auth: work => fenced(work, 'auth'),
    };
    let reconciled = false;
    const exitRecoveryMode: SessionStorePort['exitRecoveryMode'] = (actor, note) => fenced(async c => {
      const session = await c.query(`SELECT FROM browser_sessions b JOIN system_state s USING(auth_epoch)
        WHERE s.recovery_mode AND b.github_user_id=$1 AND b.expires_at>clock_timestamp() LIMIT 1`, [parseGithubUserId(actor)]);
      if (!reconciled || !note.trim() || !session.rowCount) {
        throw new RecoveryModeBlockedError('Explicit reauthorization and reconciliation required');
      }
      await c.query(`INSERT INTO audit_log(actor_user_id,action,details)
        VALUES($1,'recovery.exit',jsonb_build_object('note',$2::text))`, [parseGithubUserId(actor), clean(note)]);
      await c.query('UPDATE system_state SET recovery_mode=false,reason=NULL,updated_at=now()');
      return readState(c);
    }, 'exit');
    return {
      db, close, exitRecoveryMode, getRecoveryModeState: () => db.read(readState),
      async confirmReconciliation(proof: { priorInstanceStopped: boolean; githubReconciled: boolean; workspacesReady: boolean }) {
        reconciled = proof.priorInstanceStopped === true && proof.githubReconciled === true &&
          proof.workspacesReady === true && (await db.read(readState)).recoveryMode;
        if (!reconciled) throw new RecoveryModeBlockedError('Reconciliation incomplete');
      },
    };
  } catch (error) {
    await close();
    throw storageError(error);
  }
}
