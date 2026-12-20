export const schema = `
  CREATE TABLE IF NOT EXISTS workspace_access (
    singleton boolean PRIMARY KEY CHECK(singleton), owner_id text NOT NULL, suspended boolean NOT NULL DEFAULT false
  );
  CREATE TABLE IF NOT EXISTS members (id text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS browsers (digest text PRIMARY KEY, author text REFERENCES members ON DELETE CASCADE);`;

export async function bootstrap(db, policy) {
  if (!policy) return false;
  await db.query('BEGIN');
  const { rows: [saved] } = await db.query('SELECT * FROM workspace_access FOR UPDATE');
  if (!saved) {
    await db.query('INSERT INTO workspace_access(singleton,owner_id) VALUES(true,$1)', [policy.initial[0]]);
    await db.query('INSERT INTO members VALUES ($1),($2)', policy.initial);
  }
  // Browser sessions expire on worker replacement, not membership or accepted work.
  await db.query('DELETE FROM browsers');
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

export function accessStore(db, one, transaction, serial, member) {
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
    membership: (actor, action, id) => transaction(async () => {
      await member(actor);
      const { owner_id } = await one('SELECT owner_id FROM workspace_access FOR UPDATE');
      if (actor.author !== owner_id || id === owner_id) throw Error('Not owner');
      if (action === 'approve') {
        if (!await one(`INSERT INTO members SELECT $1 WHERE (SELECT count(*) FROM members)<10
          ON CONFLICT DO NOTHING RETURNING id`, [id])) throw Error('Conflict');
      } else {
        if (!await one('DELETE FROM members WHERE id=$1 RETURNING id', [id])) throw Error('Conflict');
        await db.query(`UPDATE runs SET status='blocked', version=version+1, activity=clock_timestamp(),
          error='Member access denied. Restore membership, Stop then Resume.'
          WHERE author=$1 AND status IN ('running','queued','waiting')`, [id]);
      }
      return { id, action };
    })
  };
}
