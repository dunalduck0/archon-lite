import pg from 'pg';
import { simulator } from './service.js';
import { randomUUID } from 'node:crypto';
import { act, commitShared, matchMemory, readMemory, schema, searchMemory } from './actions.js';
import { deliveryStore, reconcileIntents, schema as deliverySchema } from './delivery.js';
import { accessStore, acceptProbeAttempt, bootstrap, claimProbeAttempt, claimProbeMerge, claimProbeUpdate, claimRepairOpen, finishProbeMerge, finishProbeUpdate, finishRepairOpen, loadCopilotGrant, loadGithubGrant, loadProbeGrant, prepareRepositoryEvidence, readProbeAttempt, readProbeMerge, readProbeUpdate, readRepair, readRepairOpen, readRepositoryEvidence, saveRepair, watchProbeUpdate, schema as accessSchema } from './access.js';

const fields = `request_id AS "requestId", session_id AS "sessionId", author, text, status,
  reply, error, activity, version, questions, detached, target`;
const occupied = `NOT detached AND status IN ('queued','running','waiting','blocked')`;
const advance = 'version=version+1, activity=clock_timestamp()';

export function acceptance(row, author) {
  if (row === null) return null;
  if (!row) throw Error('Unavailable');
  if (row.author !== author) throw Error('Not author');
  return { requestId: row.requestId, sessionId: row.sessionId };
}

export function authorizeControl(run, author, version) {
  if (!run) throw Error('Missing');
  if (run.author !== author) throw Error('Not author');
  if (run.version !== version) throw Error('Conflict');
}

export function retry(prior, { author, sessionId, text, fingerprint, delivery, repositoryId }) {
  const { requested_session, fingerprint: original, ...saved } = prior;
  if (!!prior.target?.delivery !== !!delivery || prior.target?.repositoryId !== repositoryId ||
      requested_session !== sessionId || prior.author !== author || original !== fingerprint ||
      (original === null && prior.text !== text)) throw Error('Conflict');
  return saved;
}

export function successes(turns) {
  return turns.filter(row => row.status === 'finished').map(({ text, reply, questions }) =>
    questions.length ? { text, reply, questions } : { text, reply });
}

export async function openStore(onLoss = () => {}, policy, onSuspend = () => {}) {
  const configured = Number(process.env.PGPORT);
  const db = new pg.Client({
    host: '127.0.0.1',
    port: Number.isInteger(configured) && configured > 0 ? configured : 4202,
    connectionTimeoutMillis: 5000
  });
  const service = policy?.recovery && simulator(policy.recovery.fingerprint);
  let closed = false, suspended = false;
  function lost() {
    if (closed) return;
    closed = true;
    onLoss();
  }
  db.on('error', lost);
  db.on('end', lost);
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  const one = async (sql, args) => (await rows(sql, args))[0];
  async function suspend() {
    suspended = true;
    onSuspend();
    await db.query(`BEGIN;
      UPDATE workspace_access SET suspended=true;
      DELETE FROM browsers;
      UPDATE runs SET status='blocked', ${advance},
        error='Isolation failed. Verify attribution before Stop and Resume.' WHERE status='running';
      COMMIT`);
  }
  try {
    await db.connect();
    if (!(await one('SELECT pg_try_advisory_lock(4201) AS held')).held) throw Error('Sessions already owned');
    await db.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY, creator TEXT NOT NULL, holder TEXT NOT NULL,
        created TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS runs (
        seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, request_id TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions, requested_session TEXT, text TEXT NOT NULL, author TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued', reply TEXT, error TEXT,
        activity TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS turns ON runs(session_id, seq);
      CREATE TABLE IF NOT EXISTS sdk_sources (
        seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES runs(request_id), author TEXT NOT NULL, sdk TEXT NOT NULL,
        UNIQUE(author,sdk)
      );
      CREATE TABLE IF NOT EXISTS artifacts (
        session_id TEXT NOT NULL REFERENCES sessions, source BIGINT NOT NULL REFERENCES sdk_sources,
        original TEXT NOT NULL, display TEXT NOT NULL,
        PRIMARY KEY(session_id,display), UNIQUE(source,original)
      );
      SELECT author FROM runs LIMIT 0;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS target JSONB,
        ADD COLUMN IF NOT EXISTS questions JSONB NOT NULL DEFAULT '[]',
        ADD COLUMN IF NOT EXISTS detached BOOLEAN NOT NULL DEFAULT false;
      ${schema}
      ${deliverySchema}
      ${accessSchema}
      CREATE TABLE IF NOT EXISTS copilot_tool_prompts (
        author text PRIMARY KEY, request_id text NOT NULL,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS permission_attempts (
        author text PRIMARY KEY, request_id text NOT NULL,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS shared_attempts (
        author text PRIMARY KEY, request_id text NOT NULL,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS read_attempts (
        author text PRIMARY KEY,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS stored_tool_prompts (
        author text PRIMARY KEY, request_id text NOT NULL,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS push_attempts (
        author text PRIMARY KEY,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS parented_attempts (
        author text PRIMARY KEY,
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped'))
      );
      CREATE TABLE IF NOT EXISTS checkout_attempts (
        author text NOT NULL,
        attempt text NOT NULL DEFAULT 'bare',
        state text NOT NULL CHECK (state IN ('unresolved','accepted','stopped')),
        PRIMARY KEY (author, attempt)
      );
      ALTER TABLE checkout_attempts ADD COLUMN IF NOT EXISTS attempt text;
      UPDATE checkout_attempts SET attempt='bare' WHERE attempt IS NULL;
      ALTER TABLE checkout_attempts ALTER COLUMN attempt SET DEFAULT 'bare';
      ALTER TABLE checkout_attempts ALTER COLUMN attempt SET NOT NULL;
      DO $c2checkout$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'checkout_attempts'::regclass AND contype = 'p'
            AND pg_get_constraintdef(oid) NOT LIKE '%attempt%'
        ) THEN
          ALTER TABLE checkout_attempts DROP CONSTRAINT checkout_attempts_pkey;
          ALTER TABLE checkout_attempts ADD PRIMARY KEY (author, attempt);
        END IF;
      END
      $c2checkout$;
      UPDATE runs SET status='blocked', detached=(status='interrupted'), ${advance},
        error='Execution interrupted; result unknown. Stop to release, then Resume when free.'
        WHERE status IN ('running','interrupted');
    `);
    suspended = await bootstrap(db, policy);
    if (!suspended && policy) {
      try {
        if (service) {
          if (await one(`SELECT FROM (
              SELECT author,request_id FROM sdk_sources UNION ALL SELECT author,request_id FROM notes
              UNION ALL SELECT author,request_id FROM memory UNION ALL SELECT author,request_id FROM receipts
            ) b JOIN runs r USING(request_id) WHERE b.author<>r.author
            UNION ALL SELECT FROM artifacts a JOIN sdk_sources s ON s.seq=a.source JOIN runs r USING(request_id)
              WHERE a.session_id<>r.session_id
            UNION ALL SELECT FROM workspace_access WHERE owner_id<>$1 OR NOT EXISTS
              (SELECT FROM members WHERE id=owner_id) OR (SELECT count(*) FROM members)>10
            UNION ALL SELECT FROM runs GROUP BY target->>'workspace'
              HAVING target->>'workspace' IS NOT NULL AND count(*)>1`, [policy.initial[0]])) throw Error('Isolation failed');
          for (const { author, target } of await rows('SELECT author,target FROM runs')) {
            policy.verify(author);
            if (target) policy.recovery.revision(target);
          }
          await policy.recovery.files(await rows(`SELECT seq AS source,author,sdk FROM sdk_sources`),
            await rows('SELECT source,original,display FROM artifacts'));
        }
        await reconcileIntents(db, scope, policy.recovery, service);
      }
      catch (error) {
        if (error.message !== 'Isolation failed') throw error;
        await suspend();
        if (policy.recovery) throw error;
      }
    }
    if (suspended && policy?.recovery) throw Error('Isolation failed');
  } catch (error) {
    closed = true;
    await db.end();
    throw error;
  }

  // Keep reads and worker statements outside any in-flight acceptance transaction.
  let tail = Promise.resolve();
  function serial(work) {
    const result = tail.then(async () => {
      if (closed) throw Error('Unavailable');
      if (suspended) throw Error('Unauthorized');
      try { return await work(); }
      catch (error) {
        if (error.message !== 'Isolation failed') throw error;
        await suspend();
        throw Error('Unauthorized');
      }
    });
    tail = result.catch(() => {});
    return result;
  }
  function transaction(work) {
    return serial(async () => {
      await db.query('BEGIN');
      try {
        const result = await work();
        await db.query('COMMIT');
        return result;
      } catch (error) {
        await db.query('ROLLBACK').catch(lost);
        throw error;
      }
    });
  }
  async function member(actor) {
    if (!policy) return;
    const author = typeof actor === 'string' ? actor : actor?.author;
    if (!author || !await one(`SELECT id FROM members WHERE id=$1 AND
      ($2::text IS NULL OR EXISTS(SELECT FROM browsers WHERE digest=$2 AND author=$1))`,
    [author, typeof actor === 'string' ? null : actor.digest ?? ''])) throw Error('Unauthorized');
  }
  async function authorGrant(author, kind, repository, operation) {
    if (!policy?.github) return policy?.authorize(author, kind === 'copilot' ? 'copilot' : 'repository', repository, operation);
    if (kind === 'copilot') {
      const row = await one(`SELECT g.version, g.revoked,
        (m.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM github_denials d WHERE d.id=g.author)) AS admitted,
        (a.id IS NOT NULL AND a.id=g.author AND a.login=g.login) AS bound
        FROM github_grants g
        LEFT JOIN members m ON m.id=g.author
        LEFT JOIN github_accounts a ON a.login=g.login
        WHERE g.author=$1`, [author]);
      if (!row || row.revoked || row.admitted !== true || row.bound !== true) throw Error('Copilot denied');
      return row.version;
    }
    const row = await one(`SELECT version, login, expires_at AS "expiresAt", revoked
      FROM github_grants WHERE author=$1`, [author]);
    const failure = policy.grantFailure(row, kind, repository, policy.now());
    if (failure) throw Error(failure);
    return row.version;
  }
  async function scope(author, repository, operation) {
    await member(author);
    policy?.verify(author);
    return authorGrant(author, 'repository', repository, operation);
  }
  async function authorize(run, admit) {
    admit(run.author);
    const current = await one(`SELECT target FROM runs WHERE request_id=$1 AND session_id=$2 AND author=$3
      AND version=$4 AND status='running' AND EXISTS (
        SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'
          AND classid=0 AND objid=4201 AND objsubid=1 AND granted AND mode='ExclusiveLock'
      ) FOR UPDATE`, [run.requestId, run.sessionId, run.author, run.version]);
    if (!current || closed) throw Error('Unavailable');
    await member(run.author);
    policy?.verify(run.author);
    return current.target;
  }
  async function publish(run, target) {
    const saved = await one(`UPDATE runs SET target=$3, activity=clock_timestamp()
      WHERE request_id=$1 AND version=$2 AND status='running' RETURNING target`,
    [run.requestId, run.version, target]);
    if (!saved) throw Error('Unavailable');
    return saved.target;
  }
  async function boundMemoryAuthor(author, admit) {
    if (typeof admit !== 'function' || typeof author !== 'string' || !/^[1-9]\d{0,19}$/.test(author)) throw Error('Unauthorized');
    if (admit(author) !== author) throw Error('Unauthorized');
    await member(author);
    policy?.verify(author);
    if (policy?.github) {
      const bound = await one(`SELECT m.id FROM members m
        JOIN github_accounts a ON a.id=m.id
        WHERE m.id=$1 AND NOT EXISTS (SELECT 1 FROM github_denials d WHERE d.id=m.id)`, [author]);
      if (!bound) throw Error('Unauthorized');
    }
    return author;
  }
  async function context(id) {
    const turns = await rows(`SELECT text, reply, questions, status FROM runs
      WHERE session_id=$1 AND status='finished' ORDER BY seq`, [id]);
    return successes(turns);
  }
  const queryAuthorEntries = (author, admit) => serial(async () => {
    const bound = await boundMemoryAuthor(author, admit);
    return searchMemory(rows, bound, undefined);
  });
  return {
    ...accessStore(db, one, transaction, serial, member, policy),
    ...deliveryStore(db, transaction, authorize, publish, one, scope, service),
    get suspended() { return suspended; },
    check: actor => serial(() => member(actor)),
    probeAuthor: (author, repository, options, resolve) => typeof resolve === 'function'
      ? resolve(id => loadGithubGrant(one, id), author, repository, options)
      : { ok: false, denial: 'Repository denied', calls: 0, signIn: false },
    listProbeAuthors: () => serial(() => rows(`SELECT g.author, g.login FROM github_grants g
      JOIN members m ON m.id=g.author
      JOIN github_accounts a ON a.login=g.login AND a.id=g.author
      WHERE g.revoked=false AND NOT EXISTS(SELECT 1 FROM github_denials d WHERE d.id=g.author)
      ORDER BY g.login`)),
    probePull: (author, repository, options, resolve) => serial(() => {
      if (typeof resolve !== 'function' || options?.token || options?.row || options?.login || options?.claim) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, number: null, blocker: false };
      }
      return resolve(id => loadProbeGrant(one, id), author, repository, {
        api: options?.api,
        listOnly: options?.listOnly === true,
        claim: head => claimProbeAttempt(db, author, repository, head),
        finish: (head, number) => acceptProbeAttempt(db, author, repository, head, number),
        lookup: head => readProbeAttempt(one, author, repository, head)
      });
    }),
    repairGate: work => serial(async () => {
      try {
        if (typeof work !== 'function') throw Error('Invalid');
        return await work({
          readRepair: (repository, number) => readRepair(one, repository, number),
          saveRepair: record => saveRepair(db, record),
          readOpen: (author, repository) => readRepairOpen(one, author, repository),
          claimOpen: (author, repository) => claimRepairOpen(db, author, repository),
          finishOpen: (author, repository, number, head) => finishRepairOpen(db, author, repository, number, head),
          load: id => loadProbeGrant(one, id)
        });
      } catch {
        return { ok: false, denial: null, stopped: 'read-failed', calls: 0, signIn: false, reason: 'unavailable' };
      }
    }),
    probeMerge: (author, repository, options, resolve) => serial(async () => {
      const denied = { ok: false, denial: 'Repository denied', calls: 0, signIn: false, number: null, blocker: false, pending: false };
      if (typeof resolve !== 'function' || options?.token || options?.row || options?.login || options?.claim) return denied;
      if (options?.mode !== 'status' && options?.mode !== 'merge' && options?.mode !== 'update') return denied;
      try {
        return await resolve(id => loadProbeGrant(one, id), author, repository, {
          api: options?.api,
          mode: options.mode,
          lookupAttempt: head => readProbeAttempt(one, author, repository, head),
          lookupMerge: (number, head) => readProbeMerge(one, author, repository, number, head),
          claimMerge: (number, head) => claimProbeMerge(db, author, repository, number, head),
          finishMerge: (number, head, state) => finishProbeMerge(db, author, repository, number, head, state),
          lookupUpdate: (number, head) => readProbeUpdate(one, author, repository, number, head),
          claimUpdate: (number, head) => claimProbeUpdate(db, author, repository, number, head),
          watchUpdate: (number, head) => watchProbeUpdate(db, author, repository, number, head),
          finishUpdate: (number, head, result) => finishProbeUpdate(db, author, repository, number, head, result)
        });
      } catch {
        return { ok: false, denial: null, stopped: 'read-failed', calls: 0, signIn: false, number: null, blocker: false, pending: false };
      }
    }),
    generation: (run, admit) => transaction(async () => {
      await authorize(run, admit);
      return authorGrant(run.author, 'copilot', null, 'generate');
    }),
    copilotHandoff: (run, admit) => transaction(async () => {
      await authorize(run, admit);
      return loadCopilotGrant(one, run.author);
    }),
    occupied: () => serial(async () => (await one(`SELECT count(*)::int AS n FROM runs
      WHERE ${occupied}`)).n),
    copilotReady: author => serial(() => loadCopilotGrant(one, author)),
    claimToolRun: (author, requestId) => serial(async () => {
      const others = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied} AND request_id<>$1`, [requestId]);
      if (others.n) return null;
      return one(`UPDATE runs SET status='running', ${advance}
        WHERE request_id=$1 AND author=$2 AND status='queued' RETURNING ${fields}`, [requestId, String(author)]) ?? null;
    }),
    checkoutAuthor: (author, repository, options, resolve) => serial(async () => {
      if (typeof resolve !== 'function' || options?.token || options?.row || options?.grant) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, git: 0 };
      }
      return resolve(id => loadProbeGrant(one, id), author, repository, {
        api: options?.api,
        spawn: options?.spawn,
        destination: options?.destination,
        login: options?.login,
        fetch: options?.fetch
      });
    }),
    claimCheckout: author => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO checkout_attempts(author, attempt, state)
        VALUES($1,'revised','unresolved') ON CONFLICT (author, attempt) DO NOTHING RETURNING author`, [String(author)]);
      return { claimed: !!inserted };
    }),
    finishCheckout: (author, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE checkout_attempts SET state=$2
        WHERE author=$1 AND attempt='revised' AND state='unresolved'`, [String(author), state]);
    }),
    readGate: (author, repository, options, gate) => serial(async () => {
      if (typeof gate !== 'function' || options?.token || options?.row || options?.grant) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, readme: false };
      }
      return gate(id => loadProbeGrant(one, id), author, repository, { login: options?.login });
    }),
    readAuthor: (author, repository, options, resolve) => serial(async () => {
      if (typeof resolve !== 'function' || options?.token || options?.row || options?.grant) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, readme: false };
      }
      return resolve(id => loadProbeGrant(one, id), author, repository, {
        api: options?.api,
        fetch: options?.fetch,
        login: options?.login
      });
    }),
    pushGate: (author, repository, options, gate) => serial(async () => {
      if (typeof gate !== 'function' || repository !== 'dunalduck0/archon-lite-arena-c2' ||
          options?.token || options?.row || options?.grant || options?.destination || options?.url ||
          options?.remote || options?.spawn || options?.removeDirectory) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, git: 0, pushes: 0 };
      }
      return gate(id => loadProbeGrant(one, id), author, { login: options?.login });
    }),
    dispatchOpenPull: (author, repository, options, resolve) => serial(async () => {
      const openPullRepository = 'dunalduck0/archon-lite-arena';
      const openPullHead = 'a51560c77551d02f0d93816a937599da1b2da8c9';
      const denied = {
        ok: false, denial: 'Repository denied', calls: 0, signIn: false, number: null,
        blocker: false, git: 0, observed: null
      };
      if (typeof resolve !== 'function' || repository !== openPullRepository || String(author) !== '51274745') return denied;
      if (options?.token || options?.row || options?.grant || options?.api || options?.fetch || options?.base ||
          options?.head || options?.url || options?.destination || options?.spawn || options?.remote ||
          options?.repository || options?.login !== 'dunalduck0') return denied;
      try {
        return await resolve(id => loadProbeGrant(one, id), author, {
          listOnly: options.listOnly === true,
          claim: () => claimProbeAttempt(db, author, repository, openPullHead),
          finish: number => acceptProbeAttempt(db, author, repository, openPullHead, number),
          lookup: () => readProbeAttempt(one, author, repository, openPullHead)
        });
      } catch {
        return { ...denied, denial: null, stopped: 'unavailable' };
      }
    }),
    dispatchParentedPull: (author, repository, options, resolve) => serial(async () => {
      const parentedPullRepository = 'dunalduck0/archon-lite-arena';
      const parentedPullHead = 'cc04307d00ff51b0973c8a08786ac66c7e94b86e';
      const denied = {
        ok: false, denial: 'Repository denied', calls: 0, signIn: false, number: null,
        blocker: false, git: 0, observed: null
      };
      if (typeof resolve !== 'function' || repository !== parentedPullRepository || String(author) !== '51274745') return denied;
      if (options?.token || options?.row || options?.grant || options?.api || options?.fetch || options?.base ||
          options?.head || options?.url || options?.destination || options?.spawn || options?.remote ||
          options?.repository || options?.login !== 'dunalduck0') return denied;
      try {
        return await resolve(id => loadProbeGrant(one, id), author, {
          listOnly: options.listOnly === true,
          claim: () => claimProbeAttempt(db, author, repository, parentedPullHead),
          finish: number => acceptProbeAttempt(db, author, repository, parentedPullHead, number),
          lookup: () => readProbeAttempt(one, author, repository, parentedPullHead)
        });
      } catch {
        return { ...denied, denial: null, stopped: 'unavailable' };
      }
    }),
    dispatchFailedCheck: (author, repository, options, resolve) => serial(async () => {
      const parentedPullRepository = 'dunalduck0/archon-lite-arena';
      const denied = {
        ok: false, denial: 'Repository denied', calls: 0, signIn: false, git: 0,
        established: false, waiting: false, actionable: false, review: false, updateBranch: false, merge: false
      };
      if (typeof resolve !== 'function' || repository !== parentedPullRepository || String(author) !== '51274745') return denied;
      if (options?.token || options?.row || options?.grant || options?.api || options?.fetch || options?.base ||
          options?.head || options?.url || options?.destination || options?.spawn || options?.remote ||
          options?.repository || options?.endpoint || options?.login !== 'dunalduck0') return denied;
      try {
        return await resolve(id => loadProbeGrant(one, id), author, {});
      } catch {
        return { ...denied, denial: null, stopped: 'unavailable' };
      }
    }),
    pushAuthor: (author, repository, options, resolve) => serial(async () => {
      if (typeof resolve !== 'function' || repository !== 'dunalduck0/archon-lite-arena-c2' ||
          options?.token || options?.row || options?.grant || options?.destination || options?.url ||
          options?.remote || options?.repository) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, git: 0, pushes: 0, askpass: false };
      }
      return resolve(id => loadProbeGrant(one, id), author, {
        login: options?.login,
        spawn: options?.spawn,
        removeDirectory: options?.removeDirectory
      });
    }),
    claimParented: author => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO parented_attempts(author, state)
        VALUES($1,'unresolved') ON CONFLICT (author) DO NOTHING RETURNING author`, [String(author)]);
      return { claimed: !!inserted };
    }),
    finishParented: (author, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE parented_attempts SET state=$2
        WHERE author=$1 AND state='unresolved'`, [String(author), state]);
    }),
    parentedAuthor: (author, repository, options, resolve) => serial(async () => {
      if (typeof resolve !== 'function' || repository !== 'dunalduck0/archon-lite-arena-c2' ||
          options?.token || options?.row || options?.grant || options?.destination || options?.url ||
          options?.remote || options?.repository || options?.api || options?.fetch || options?.base ||
          options?.endpoint) {
        return { ok: false, denial: 'Repository denied', calls: 0, signIn: false, git: 0, fetches: 0, pushes: 0, askpass: false, parent: null };
      }
      return resolve(id => loadProbeGrant(one, id), author, {
        login: options?.login,
        spawn: options?.spawn,
        removeDirectory: options?.removeDirectory
      });
    }),
    claimPush: author => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO push_attempts(author, state)
        VALUES($1,'unresolved') ON CONFLICT (author) DO NOTHING RETURNING author`, [String(author)]);
      return { claimed: !!inserted };
    }),
    finishPush: (author, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE push_attempts SET state=$2
        WHERE author=$1 AND state='unresolved'`, [String(author), state]);
    }),
    claimRead: author => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO read_attempts(author, state)
        VALUES($1,'unresolved') ON CONFLICT (author) DO NOTHING RETURNING author`, [String(author)]);
      return { claimed: !!inserted };
    }),
    finishRead: (author, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE read_attempts SET state=$2
        WHERE author=$1 AND state='unresolved'`, [String(author), state]);
    }),
    prepareStoredEvidence: record => transaction(async () => prepareRepositoryEvidence(db, record)),
    readStoredEvidence: author => serial(() => readRepositoryEvidence(one, author)),
    claimStoredPrompt: (author, requestId) => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? '')) || typeof requestId !== 'string' || !requestId) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO stored_tool_prompts(author, request_id, state)
        VALUES($1,$2,'unresolved') ON CONFLICT DO NOTHING RETURNING author`, [String(author), requestId]);
      return { claimed: !!inserted };
    }),
    finishStoredPrompt: (author, requestId, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE stored_tool_prompts SET state=$3
        WHERE author=$1 AND request_id=$2 AND state='unresolved'`, [String(author), requestId, state]);
    }),
    releaseDispatch: (author, requestId) => transaction(async () => {
      await db.query(`UPDATE runs SET status='stopped', detached=true
        WHERE request_id=$1 AND author=$2 AND NOT detached
          AND status IN ('queued','running','waiting','blocked')`, [requestId, String(author)]);
    }),
    claimToolPrompt: (author, requestId) => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? '')) || typeof requestId !== 'string' || !requestId) throw Error('Invalid');
      const inserted = await one(`INSERT INTO copilot_tool_prompts(author, request_id, state)
        VALUES($1,$2,'unresolved') ON CONFLICT DO NOTHING RETURNING author`, [String(author), requestId]);
      return { claimed: !!inserted };
    }),
    finishToolPrompt: (author, requestId, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE copilot_tool_prompts SET state=$3
        WHERE author=$1 AND request_id=$2 AND state='unresolved'`, [String(author), requestId, state]);
    }),
    claimPermission: (author, requestId) => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? '')) || typeof requestId !== 'string' || !requestId) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO permission_attempts(author, request_id, state)
        VALUES($1,$2,'unresolved') ON CONFLICT (author) DO NOTHING RETURNING author`, [String(author), requestId]);
      return { claimed: !!inserted };
    }),
    finishPermission: (author, requestId, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE permission_attempts SET state=$3
        WHERE author=$1 AND request_id=$2 AND state='unresolved'`, [String(author), requestId, state]);
    }),
    claimShared: (author, requestId) => transaction(async () => {
      if (!/^[1-9]\d{0,19}$/.test(String(author ?? '')) || typeof requestId !== 'string' || !requestId) throw Error('Invalid');
      const busy = await one(`SELECT count(*)::int AS n FROM runs WHERE ${occupied}`);
      if (busy.n) return { claimed: false };
      const inserted = await one(`INSERT INTO shared_attempts(author, request_id, state)
        VALUES($1,$2,'unresolved') ON CONFLICT (author) DO NOTHING RETURNING author`, [String(author), requestId]);
      return { claimed: !!inserted };
    }),
    finishShared: (author, requestId, state) => transaction(async () => {
      if (state !== 'accepted' && state !== 'stopped') throw Error('Invalid');
      await db.query(`UPDATE shared_attempts SET state=$3
        WHERE author=$1 AND request_id=$2 AND state='unresolved'`, [String(author), requestId, state]);
    }),
    commitSharedEntry: (run, admit, callId) => transaction(async () => {
      if (typeof callId !== 'string' || !callId || callId.includes('\0')) throw Error('Invalid');
      await authorize(run, admit);
      const saved = await commitShared(rows, run);
      if (!saved) throw Error('Unavailable');
      const current = await one(`SELECT status, version FROM runs WHERE request_id=$1 AND author=$2`,
        [run.requestId, run.author]);
      if (!current || current.status !== 'running' || current.version !== run.version) throw Error('Unavailable');
      return saved;
    }),
    readAuthorEntry: (id, author, admit) => serial(async () => {
      const bound = await boundMemoryAuthor(author, admit);
      return readMemory(rows, id, bound);
    }),
    queryAuthorEntries,
    matchAuthorEntries: (author, admit, text) => text === ''
      ? queryAuthorEntries(author, admit)
      : serial(async () => {
        const bound = await boundMemoryAuthor(author, admit);
        return matchMemory(rows, bound, text);
      }),
    async close() {
      closed = true;
      await tail;
      try { await db.query('SELECT pg_advisory_unlock(4201)'); } catch { /* already closed */ }
      await db.end();
    },
    list: () => serial(() => rows(`
      SELECT session_id AS "sessionId", (SELECT status FROM runs WHERE session_id=r.session_id
        ORDER BY (${occupied}) DESC, CASE WHEN ${occupied} THEN seq END, activity DESC LIMIT 1) AS status,
        creator, holder, created,
        ARRAY(SELECT DISTINCT author FROM runs WHERE session_id=r.session_id ORDER BY author) AS participants,
        ARRAY(SELECT CASE WHEN target#>>'{delivery,confirmedMerge}' IS NOT NULL THEN 'merged'
          WHEN status IN ('blocked','stopped','failed') THEN status
          WHEN target#>>'{delivery,pr,evidence,ci}'='failed' THEN 'failed' ELSE 'pending' END
          FROM runs WHERE session_id=r.session_id AND target#>'{delivery,pr}' IS NOT NULL ORDER BY seq) AS prs,
        (SELECT text FROM runs WHERE session_id=r.session_id ORDER BY seq LIMIT 1) AS title,
        (SELECT max(activity) FROM runs WHERE session_id=r.session_id) AS activity
      FROM runs r JOIN sessions USING(session_id) WHERE seq IN (SELECT max(seq) FROM runs GROUP BY session_id)
      ORDER BY activity DESC, seq DESC`)),
    history: id => serial(() => rows(`SELECT ${fields}, ARRAY(
      SELECT text FROM notes n WHERE n.request_id=r.request_id ORDER BY n.seq
    ) AS notes FROM runs r WHERE session_id=$1 ORDER BY seq`, [id])),
    action: (run, admit, call, bound, edit, grant) => transaction(async () => {
      const target = await authorize(run, admit);
      if (policy && await authorGrant(run.author, 'copilot', null, 'generate') !== grant) throw Error('Copilot denied');
      if (target?.fence === run.version) throw Error('Unavailable');
      return act(rows, run, call, bound, async () => {
        const next = target && edit?.(target, call.args);
        if (!next) return null;
        await publish(run, next);
        return [{ path: call.args.path }];
      });
    }),
    checkpoint: (run, admit, revision, step, result) => transaction(async () => {
      const target = await authorize(run, admit);
      if (!target || target.revision !== revision ||
          (step === 'test' && (target.build !== 'passed' || target.fence !== run.version)) ||
          (result && (target.phase !== step || target.fence !== run.version))) throw Error('Unavailable');
      if (result) {
        target[step] = result;
        if (target.delivery && step === 'test' && result === 'passed') target.delivery.verified = revision;
        target.phase = `${step} ${result}`;
      } else {
        if (step === 'build') target.build = target.test = 'not-run';
        target.phase = step;
        target.fence = run.version;
      }
      return publish(run, target);
    }),
    confirm: (run, admit) => serial(() => authorize(run, admit)),
    bind: (run, admit, sdk) => transaction(async () => {
      await authorize(run, admit);
      await db.query('INSERT INTO sdk_sources(request_id,author,sdk) VALUES($1,$2,$3)',
        [run.requestId, run.author, sdk]);
    }),
    sources: id => serial(() => rows(`SELECT s.seq AS source,s.author,s.sdk FROM sdk_sources s
      JOIN runs r USING(request_id) WHERE r.session_id=$1 ORDER BY s.seq`, [id])),
    source: (id, display) => serial(() => one(`SELECT s.author,s.sdk,a.original FROM artifacts a
      JOIN sdk_sources s ON s.seq=a.source JOIN runs r USING(request_id)
      WHERE a.session_id=$1 AND r.session_id=$1 AND a.display=$2`, [id, display])),
    reserve: (id, entries, assign, actor) => transaction(async () => {
      await member(actor);
      const saved = await rows('SELECT source,original,display FROM artifacts WHERE session_id=$1', [id]);
      const { additions, tree } = assign(entries, saved);
      for (const { source, original, display } of additions) {
        await db.query('INSERT INTO artifacts(session_id,source,original,display) VALUES($1,$2,$3,$4)',
          [id, source, original, display]);
      }
      return tree;
    }),
    context: id => serial(() => context(id)),
    acceptance: (id, author, actor) => serial(async () => {
      await member(actor);
      const found = await rows(`SELECT request_id AS "requestId", session_id AS "sessionId", author
        FROM runs WHERE request_id=$1`, [id]);
      return acceptance(found.length ? found[0] : null, author);
    }),
    transfer: (id, author, actor = author) => transaction(async () => {
      await member(actor);
      const row = await one('UPDATE sessions SET holder=$2 WHERE session_id=$1 RETURNING holder', [id, author]);
      if (!row) throw Error('Missing');
      return row;
    }),
    accept: ({ requestId, sessionId = null, text, author, fingerprint = null, repositoryId, delivery }, resolve, actor = author) => transaction(async () => {
      await member(actor);
      const prior = await one(`SELECT ${fields}, requested_session, fingerprint FROM runs WHERE request_id=$1`, [requestId]);
      if (prior) return retry(prior, { author, sessionId, text, fingerprint, delivery, repositoryId });
      const id = sessionId ?? randomUUID();
      if (sessionId === null) {
        await db.query('INSERT INTO sessions(session_id,creator,holder) VALUES($1,$2,$2)', [id, author]);
      } else {
        const row = await one('SELECT holder FROM sessions WHERE session_id=$1 FOR UPDATE', [id]);
        if (!row) throw Error('Missing');
        if (row.holder !== author) throw Error('Not holder');
      }
      const target = repositoryId === undefined ? null : resolve(repositoryId);
      return one(`INSERT INTO runs(request_id,session_id,requested_session,text,author,fingerprint,target)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${fields}`, [requestId, id, sessionId, text, author, fingerprint, target]);
    }),
    claim: (capacity = 1) => serial(() => one(`WITH heads AS (
        SELECT DISTINCT ON (session_id) seq, status, version, questions, target FROM runs
        WHERE ${occupied} AND request_id NOT IN (
          SELECT request_id FROM permission_attempts UNION ALL SELECT request_id FROM shared_attempts)
        ORDER BY session_id, seq
      )
      UPDATE runs SET status='running', ${advance}
      WHERE (seq,status,version)=(SELECT seq,status,version FROM heads
        WHERE status='queued' OR (status='waiting' AND questions->-1 ? 'answer'
          AND target#>>'{delivery,waiting}' IS DISTINCT FROM 'true')
        ORDER BY seq LIMIT 1)
      AND (SELECT count(*) FROM runs WHERE status='running') < $1 RETURNING ${fields}`, [capacity])),
    dispatch: (run, start) => serial(async () => {
      if (await one(`SELECT 1 FROM permission_attempts WHERE request_id=$1
        UNION ALL SELECT 1 FROM shared_attempts WHERE request_id=$1`, [run.requestId])) return;
      const history = await context(run.sessionId);
      const current = await one(`SELECT 1 FROM runs WHERE request_id=$1 AND version=$2 AND status='running'`,
        [run.requestId, run.version]);
      if (current && !closed) start(history);
    }),
    finish: ({ requestId, version, author }, { reply = null, error = null, question, blocked, revision, wait }) => serial(async () => {
      policy?.verify(author);
      return (await db.query(`UPDATE runs SET status=$1, reply=$2, error=$3, questions=questions || $6::jsonb,
        ${advance} WHERE request_id=$4 AND version=$5 AND status='running'
        AND (target IS NULL OR $1 <> 'finished' OR (target->>'revision'=$7 AND
          (CASE WHEN target ? 'delivery' THEN target#>>'{delivery,pr,merged}'=target->>'digest'
            AND target#>>'{delivery,confirmedMerge}'=target->>'digest'
            AND target#>>'{delivery,verified}'=$7 ELSE target->>'fence'=version::text END)
          AND target->>'build'='passed' AND target->>'test'='passed'))`,
      [blocked ? 'blocked' : question || wait ? 'waiting' : error ? 'failed' : 'finished', reply, error, requestId, version,
        JSON.stringify(question ? [{ id: randomUUID(), question }] : []), revision])).rowCount === 1;
    }),
    control: (author, { requestId, version, action, questionId, answer }, safe = value => value, actor = author) => transaction(async () => {
      await member(actor);
      const run = await one(`SELECT ${fields} FROM runs WHERE request_id=$1 FOR UPDATE`, [requestId]);
      authorizeControl(run, author, version);
      const last = run.questions.at(-1);
      let next;
      if (action === 'answer' && run.status === 'waiting' && last?.id === questionId && !last.answer) {
        last.answer = answer;
        next = 'waiting';
      } else if (action === 'stop' && ['running', 'waiting', 'blocked'].includes(run.status)) {
        next = 'stopped';
      } else if (action === 'resume' && run.status === 'stopped') {
        if (await one(`SELECT 1 FROM permission_attempts WHERE request_id=$1
          UNION ALL SELECT 1 FROM shared_attempts WHERE request_id=$1`, [requestId])) throw Error('Conflict');
        if (await one(`SELECT 1 FROM runs WHERE session_id=$1 AND ${occupied}`, [run.sessionId])) throw Error('Conflict');
        next = 'queued';
        if (last && !last.answer) {
          last.id = randomUUID();
          next = 'waiting';
        }
      } else throw Error('Conflict');
      const saved = await one(`UPDATE runs SET status=$1, questions=$2, detached=false, error=NULL, ${advance}
        WHERE request_id=$3 AND version=$4 AND status=$5 AND author=$6 RETURNING ${fields}`,
      [next, JSON.stringify(safe(run.questions)), requestId, version, run.status, author]);
      if (!saved) throw Error('Conflict');
      return saved;
    })
  };
}
