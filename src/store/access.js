import { randomUUID } from 'node:crypto';

export const schema = `
  CREATE TABLE IF NOT EXISTS workspace_access (
    singleton boolean PRIMARY KEY CHECK(singleton), owner_id text NOT NULL, suspended boolean NOT NULL DEFAULT false
  );
  CREATE TABLE IF NOT EXISTS members (id text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS browsers (digest text PRIMARY KEY, author text REFERENCES members ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS github_accounts (
    login text PRIMARY KEY, id text NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS github_grants (
    author text PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    login text NOT NULL, token text NOT NULL, version text NOT NULL,
    expires_at timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false
  );
  CREATE TABLE IF NOT EXISTS github_denials (
    id text PRIMARY KEY, denied_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE TABLE IF NOT EXISTS github_probe_attempts (
    author text NOT NULL, repository text NOT NULL, head text NOT NULL,
    state text NOT NULL CHECK (state IN ('unresolved','accepted')), number integer,
    PRIMARY KEY (author, repository, head)
  );
  CREATE TABLE IF NOT EXISTS github_probe_merges (
    author text NOT NULL, repository text NOT NULL, number integer NOT NULL, head text NOT NULL,
    state text NOT NULL CHECK (state IN ('unresolved','accepted','rejected')),
    PRIMARY KEY (author, repository, number, head)
  );
  CREATE TABLE IF NOT EXISTS github_repairs (
    repository text NOT NULL, number integer NOT NULL, author text,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 3),
    head text, finding text,
    state text NOT NULL CHECK (state IN ('idle','waiting','charged','unresolved','accepted','blocked','stopped')),
    intent text, expected text, live boolean NOT NULL DEFAULT false, live_used boolean NOT NULL DEFAULT false,
    fence integer NOT NULL DEFAULT 0, stopped boolean NOT NULL DEFAULT false,
    PRIMARY KEY (repository, number)
  );
  CREATE TABLE IF NOT EXISTS github_repair_opens (
    author text NOT NULL, repository text NOT NULL,
    state text NOT NULL CHECK (state IN ('unresolved','accepted')), number integer, head text,
    PRIMARY KEY (author, repository)
  );
  CREATE TABLE IF NOT EXISTS github_probe_updates (
    author text NOT NULL, repository text NOT NULL, number integer NOT NULL, expected_head text NOT NULL,
    state text NOT NULL CHECK (state IN ('unresolved','watching','accepted')), result_head text,
    PRIMARY KEY (author, repository, number, expected_head)
  );
  CREATE TABLE IF NOT EXISTS repository_evidence (
    author text PRIMARY KEY,
    login text NOT NULL,
    repository text NOT NULL,
    branch text NOT NULL,
    sha text NOT NULL,
    readme text NOT NULL
  );`;

function evidenceRecord(record) {
  if (!record || typeof record !== 'object') throw Error('Invalid');
  const author = String(record.author ?? '');
  if (!/^[1-9]\d{0,19}$/.test(author)) throw Error('Invalid');
  const saved = { author };
  for (const key of ['login', 'repository', 'branch', 'sha', 'readme']) {
    if (typeof record[key] !== 'string' || !record[key] || record[key].includes('\0')) throw Error('Invalid');
    saved[key] = record[key];
  }
  return saved;
}

export async function prepareRepositoryEvidence(db, record) {
  const saved = evidenceRecord(record);
  const inserted = await db.query(`INSERT INTO repository_evidence(author, login, repository, branch, sha, readme)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (author) DO NOTHING RETURNING author`,
  [saved.author, saved.login, saved.repository, saved.branch, saved.sha, saved.readme]);
  const row = (await db.query(`SELECT author, login, repository, branch, sha, readme
    FROM repository_evidence WHERE author=$1`, [saved.author])).rows[0] ?? null;
  return { inserted: inserted.rowCount === 1, row };
}

export async function readRepositoryEvidence(one, author) {
  if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return null;
  return await one(`SELECT author, login, repository, branch, sha, readme
    FROM repository_evidence WHERE author=$1`, [String(author)]) ?? null;
}

export async function loadGithubGrant(one, author) {
  if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return null;
  return await one(`SELECT author, login, token, revoked FROM github_grants WHERE author=$1`, [String(author)]) ?? null;
}

export async function loadCopilotGrant(one, author) {
  if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return null;
  return await one(`SELECT g.version, g.login, g.revoked, g.token AS grant,
      (m.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM github_denials d WHERE d.id=g.author)) AS admitted,
      (a.id IS NOT NULL AND a.id=g.author AND a.login=g.login) AS bound
    FROM github_grants g
    LEFT JOIN members m ON m.id=g.author
    LEFT JOIN github_accounts a ON a.login=g.login
    WHERE g.author=$1`, [String(author)]) ?? null;
}

export async function loadProbeGrant(one, author) {
  if (!/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return null;
  return await one(`SELECT g.author, g.login, g.token, g.revoked,
      (m.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM github_denials d WHERE d.id=g.author)) AS admitted,
      (a.id IS NOT NULL AND a.id=g.author) AS bound
    FROM github_grants g
    LEFT JOIN members m ON m.id=g.author
    LEFT JOIN github_accounts a ON a.login=g.login
    WHERE g.author=$1`, [String(author)]) ?? null;
}

function attemptHead(head) {
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw Error('Invalid');
  return head;
}

export async function readProbeAttempt(one, author, repository, head) {
  return await one(`SELECT state, number FROM github_probe_attempts
    WHERE author=$1 AND repository=$2 AND head=$3`, [String(author), repository, attemptHead(head)]) ?? null;
}

export async function claimProbeAttempt(db, author, repository, head) {
  const sha = attemptHead(head);
  await db.query('BEGIN');
  try {
    const inserted = await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state)
      VALUES($1,$2,$3,'unresolved') ON CONFLICT DO NOTHING RETURNING state`, [String(author), repository, sha]);
    const existing = inserted.rowCount ? null : (await db.query(`SELECT state, number FROM github_probe_attempts
      WHERE author=$1 AND repository=$2 AND head=$3`, [String(author), repository, sha])).rows[0];
    await db.query('COMMIT');
    if (inserted.rowCount) return { claimed: true, state: 'unresolved', number: null };
    return { claimed: false, state: existing?.state ?? 'unresolved', number: existing?.number ?? null };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export async function acceptProbeAttempt(db, author, repository, head, number) {
  if (!Number.isInteger(number) || number <= 0) throw Error('Invalid');
  await db.query(`INSERT INTO github_probe_attempts(author, repository, head, state, number)
    VALUES($1,$2,$3,'accepted',$4)
    ON CONFLICT (author, repository, head) DO UPDATE SET state='accepted', number=EXCLUDED.number
    WHERE github_probe_attempts.number IS NULL OR github_probe_attempts.number=EXCLUDED.number`,
  [String(author), repository, attemptHead(head), number]);
}

export async function readProbeMerge(one, author, repository, number, head) {
  if (!Number.isInteger(number) || number <= 0) return null;
  return await one(`SELECT state FROM github_probe_merges
    WHERE author=$1 AND repository=$2 AND number=$3 AND head=$4`,
  [String(author), repository, number, attemptHead(head)]) ?? null;
}

export async function claimProbeMerge(db, author, repository, number, head) {
  if (!Number.isInteger(number) || number <= 0) throw Error('Invalid');
  const sha = attemptHead(head);
  await db.query('BEGIN');
  try {
    const inserted = await db.query(`INSERT INTO github_probe_merges(author, repository, number, head, state)
      VALUES($1,$2,$3,$4,'unresolved') ON CONFLICT DO NOTHING RETURNING state`,
    [String(author), repository, number, sha]);
    const existing = inserted.rowCount ? null : (await db.query(`SELECT state FROM github_probe_merges
      WHERE author=$1 AND repository=$2 AND number=$3 AND head=$4`,
    [String(author), repository, number, sha])).rows[0];
    await db.query('COMMIT');
    if (inserted.rowCount) return { claimed: true, state: 'unresolved' };
    return { claimed: false, state: existing?.state ?? 'unresolved' };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export async function finishProbeMerge(db, author, repository, number, head, state) {
  if (!Number.isInteger(number) || number <= 0 || (state !== 'accepted' && state !== 'rejected')) throw Error('Invalid');
  await db.query(`INSERT INTO github_probe_merges(author, repository, number, head, state)
    VALUES($1,$2,$3,$4,$5)
    ON CONFLICT (author, repository, number, head) DO UPDATE SET state=EXCLUDED.state
    WHERE github_probe_merges.state='unresolved' OR github_probe_merges.state=EXCLUDED.state`,
  [String(author), repository, number, attemptHead(head), state]);
}

export async function readProbeUpdate(one, author, repository, number, head) {
  if (!Number.isInteger(number) || number <= 0) return null;
  return await one(`SELECT state, result_head AS result FROM github_probe_updates
    WHERE author=$1 AND repository=$2 AND number=$3 AND expected_head=$4`,
  [String(author), repository, number, attemptHead(head)]) ?? null;
}

export async function claimProbeUpdate(db, author, repository, number, head) {
  if (!Number.isInteger(number) || number <= 0) throw Error('Invalid');
  const sha = attemptHead(head);
  await db.query('BEGIN');
  try {
    const inserted = await db.query(`INSERT INTO github_probe_updates(author, repository, number, expected_head, state)
      VALUES($1,$2,$3,$4,'unresolved') ON CONFLICT DO NOTHING RETURNING state`,
    [String(author), repository, number, sha]);
    const existing = inserted.rowCount ? null : (await db.query(`SELECT state, result_head AS result FROM github_probe_updates
      WHERE author=$1 AND repository=$2 AND number=$3 AND expected_head=$4`,
    [String(author), repository, number, sha])).rows[0];
    await db.query('COMMIT');
    if (inserted.rowCount) return { claimed: true, state: 'unresolved', result: null };
    return { claimed: false, state: existing?.state ?? 'unresolved', result: existing?.result ?? null };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export async function watchProbeUpdate(db, author, repository, number, head) {
  if (!Number.isInteger(number) || number <= 0) throw Error('Invalid');
  await db.query(`UPDATE github_probe_updates SET state='watching'
    WHERE author=$1 AND repository=$2 AND number=$3 AND expected_head=$4 AND state='unresolved'`,
  [String(author), repository, number, attemptHead(head)]);
}

export async function finishProbeUpdate(db, author, repository, number, head, result) {
  if (!Number.isInteger(number) || number <= 0) throw Error('Invalid');
  const next = attemptHead(result);
  await db.query(`INSERT INTO github_probe_updates(author, repository, number, expected_head, state, result_head)
    VALUES($1,$2,$3,$4,'accepted',$5)
    ON CONFLICT (author, repository, number, expected_head) DO UPDATE
    SET state='accepted', result_head=EXCLUDED.result_head
    WHERE github_probe_updates.result_head IS NULL OR github_probe_updates.result_head=EXCLUDED.result_head`,
  [String(author), repository, number, attemptHead(head), next]);
}

export async function readRepair(one, repository, number) {
  if (!Number.isInteger(number) || number <= 0) return null;
  return await one(`SELECT author, attempts, head, finding, state, intent, expected, live,
      live_used AS "liveUsed", fence, stopped
    FROM github_repairs WHERE repository=$1 AND number=$2`, [repository, number]) ?? null;
}

export async function saveRepair(db, record) {
  const attempts = record?.attempts ?? 0;
  if (!record?.repository || !Number.isInteger(record.number) || record.number <= 0 ||
      !Number.isInteger(attempts) || attempts < 0 || attempts > 3) throw Error('Invalid');
  await db.query(`INSERT INTO github_repairs(repository, number, author, attempts, head, finding, state, intent, expected, live, live_used, fence, stopped)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT (repository, number) DO UPDATE SET
      author=EXCLUDED.author, attempts=EXCLUDED.attempts, head=EXCLUDED.head, finding=EXCLUDED.finding,
      state=EXCLUDED.state, intent=EXCLUDED.intent, expected=EXCLUDED.expected, live=EXCLUDED.live,
      live_used=EXCLUDED.live_used, fence=EXCLUDED.fence, stopped=EXCLUDED.stopped
    WHERE github_repairs.attempts<=EXCLUDED.attempts AND github_repairs.fence<=EXCLUDED.fence`,
  [record.repository, record.number, record.author ?? null, attempts, record.head ?? null, record.finding ?? null,
    record.state ?? 'idle', record.intent ?? null, record.expected ?? null, record.live === true,
    record.liveUsed === true, record.fence ?? 0, record.stopped === true]);
}

export async function readRepairOpen(one, author, repository) {
  return await one(`SELECT state, number, head FROM github_repair_opens WHERE author=$1 AND repository=$2`,
    [String(author), repository]) ?? null;
}

export async function claimRepairOpen(db, author, repository) {
  await db.query('BEGIN');
  try {
    const inserted = await db.query(`INSERT INTO github_repair_opens(author, repository, state)
      VALUES($1,$2,'unresolved') ON CONFLICT DO NOTHING RETURNING state`, [String(author), repository]);
    const existing = inserted.rowCount ? null : (await db.query(`SELECT state, number, head FROM github_repair_opens
      WHERE author=$1 AND repository=$2`, [String(author), repository])).rows[0];
    await db.query('COMMIT');
    if (inserted.rowCount) return { claimed: true, state: 'unresolved', number: null, head: null };
    return { claimed: false, state: existing?.state ?? 'unresolved', number: existing?.number ?? null, head: existing?.head ?? null };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

export async function finishRepairOpen(db, author, repository, number, head) {
  if (!Number.isInteger(number) || number <= 0 || !/^[0-9a-f]{40}$/.test(head ?? '')) throw Error('Invalid');
  await db.query(`INSERT INTO github_repair_opens(author, repository, state, number, head)
    VALUES($1,$2,'accepted',$3,$4)
    ON CONFLICT (author, repository) DO UPDATE SET state='accepted', number=EXCLUDED.number, head=EXCLUDED.head
    WHERE github_repair_opens.number IS NULL OR github_repair_opens.number=EXCLUDED.number`,
  [String(author), repository, number, head]);
}

export async function bootstrap(db, policy) {
  if (!policy) return false;
  await db.query('BEGIN');
  const { rows: [saved] } = await db.query('SELECT * FROM workspace_access FOR UPDATE');
  if (!saved) {
    if (policy.github) {
      await db.query('INSERT INTO workspace_access(singleton,owner_id) VALUES(true,$1)', [policy.ownerLogin]);
    } else {
      await db.query('INSERT INTO workspace_access(singleton,owner_id) VALUES(true,$1)', [policy.initial[0]]);
      await db.query('INSERT INTO members VALUES ($1),($2)', policy.initial);
    }
  }
  // Fixture browser rows expire on worker replacement. A GitHub browser session
  // survives replacement so a restart does not spend another device code.
  if (!policy?.github) await db.query('DELETE FROM browsers');
  let suspended = !!saved?.suspended;
  if (!suspended || policy.recoverIsolation) {
    const { rows } = await db.query('SELECT id FROM members');
    try {
      for (const { id } of rows) policy.verify(id);
      suspended = false;
    } catch { suspended = true; }
    await db.query('UPDATE workspace_access SET suspended=$1', [suspended]);
  }
  await db.query('COMMIT');
  return suspended;
}

export function accessStore(db, one, transaction, serial, member, policy) {
  async function membership(actor, action, id) {
    return transaction(async () => {
      await member(actor);
      const { owner_id } = await one('SELECT owner_id FROM workspace_access FOR UPDATE');
      if (actor.author !== owner_id || id === owner_id) throw Error('Not owner');
      if (action === 'approve') {
        if (policy?.github) await db.query('DELETE FROM github_denials WHERE id=$1', [id]);
        if (!await one(`INSERT INTO members SELECT $1 WHERE (SELECT count(*) FROM members)<10
          ON CONFLICT DO NOTHING RETURNING id`, [id])) throw Error('Conflict');
      } else {
        if (!await one('DELETE FROM members WHERE id=$1 RETURNING id', [id])) throw Error('Conflict');
        await db.query(`UPDATE runs SET status='blocked', version=version+1, activity=clock_timestamp(),
          error='Member access denied. Restore membership, Stop then Resume.'
          WHERE author=$1 AND status IN ('running','queued','waiting')`, [id]);
      }
      return { id, action };
    });
  }
  return {
    signIn: (author, previous, digest) => transaction(async () => {
      await member(author);
      await db.query('DELETE FROM browsers WHERE digest=$1', [previous]);
      await db.query('INSERT INTO browsers VALUES($1,$2)', [digest, author]);
    }),
    signOut: digest => transaction(async () => {
      if (!await one('DELETE FROM browsers WHERE digest=$1 RETURNING author', [digest])) throw Error('Unauthorized');
    }),
    access: digest => serial(async () => {
      const actor = await one('SELECT digest,author FROM browsers JOIN members ON id=author WHERE digest=$1', [digest]);
      if (!actor) throw Error('Unauthorized');
      return actor;
    }),
    membership: (actor, action, id) => {
      if (!(policy?.github && action === 'revoke')) return membership(actor, action, id);
      return policy.revokeThenRetire(async () => {
        await transaction(async () => {
          await member(actor);
          const { owner_id } = await one('SELECT owner_id FROM workspace_access FOR UPDATE');
          if (actor.author !== owner_id || id === owner_id) throw Error('Not owner');
          await db.query(`INSERT INTO github_denials(id) VALUES($1)
            ON CONFLICT (id) DO UPDATE SET denied_at=clock_timestamp()`, [id]);
          await db.query('DELETE FROM github_grants WHERE author=$1', [id]);
        });
      }, async () => {
        if (typeof policy.retireClients === 'function') await policy.retireClients(id);
        await transaction(async () => {
          await member(actor);
          if (!await one('SELECT id FROM github_denials WHERE id=$1', [id])) throw Error('Conflict');
          await db.query('DELETE FROM browsers WHERE author=$1', [id]);
          if (!await one('DELETE FROM members WHERE id=$1 RETURNING id', [id])) throw Error('Conflict');
          await db.query(`UPDATE runs SET status='blocked', version=version+1, activity=clock_timestamp(),
            error='Member access denied. Restore membership, Stop then Resume.'
            WHERE author=$1 AND status IN ('running','queued','waiting')`, [id]);
        });
        return { id, action };
      });
    },
    admitGithub: input => transaction(async () => {
      const { login, id, accessToken, expiresAt, sessionDigest } = input ?? {};
      if (!/^[1-9]\d{0,19}$/.test(id ?? '') || !/^[A-Za-z0-9-]{1,39}$/.test(login ?? '') ||
          typeof accessToken !== 'string' || !accessToken || !sessionDigest) throw Error('Invalid');
      await one('SELECT owner_id FROM workspace_access FOR UPDATE');
      const { rows: memberRows } = await db.query('SELECT id FROM members');
      const { rows: denialRows } = await db.query('SELECT id FROM github_denials');
      const { rows: bindingRows } = await db.query('SELECT login, id FROM github_accounts');
      const decision = policy.decideAdmission({
        login, id, members: memberRows.map(row => row.id), denials: denialRows.map(row => row.id),
        bindings: bindingRows, count: memberRows.length
      });
      if (!decision.admit) return null;
      if (!memberRows.some(row => row.id === id)) {
        if (!await one(`INSERT INTO members SELECT $1 WHERE (SELECT count(*) FROM members)<10
          ON CONFLICT DO NOTHING RETURNING id`, [id])) return null;
      }
      await db.query(`INSERT INTO github_accounts(login, id) VALUES($1,$2)
        ON CONFLICT (login) DO NOTHING`, [login, id]);
      const bound = await one('SELECT id FROM github_accounts WHERE login=$1', [login]);
      if (!bound || bound.id !== id) throw Error('Conflict');
      if (decision.owner) {
        await db.query('UPDATE workspace_access SET owner_id=$1 WHERE owner_id=$2 OR owner_id=$1', [id, policy.ownerLogin]);
      }
      await db.query(`INSERT INTO github_grants(author, login, token, version, expires_at, revoked)
        VALUES($1,$2,$3,$4,$5,false)
        ON CONFLICT (author) DO UPDATE SET login=EXCLUDED.login, token=EXCLUDED.token, version=EXCLUDED.version,
          expires_at=EXCLUDED.expires_at, revoked=false`,
      [id, login, accessToken, randomUUID(), expiresAt]);
      await db.query('INSERT INTO browsers(digest, author) VALUES($1,$2)', [sessionDigest, id]);
      return { author: id };
    })
  };
}
