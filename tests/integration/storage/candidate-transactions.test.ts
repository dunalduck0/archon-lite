import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { withStorage } from './fixture.js';

const session = 'ca92f16c-f641-4dbb-95b9-84e2426ba162';
const seed = `
  UPDATE public.system_state SET instance_epoch=4, recovery_mode=false;
  INSERT INTO public.sessions(session_id,title,github_repo_id,repo_full_name,base_branch,created_by_user_id,generation)
  VALUES ('${session}','Title',7,'org/repo','main',1,3)`;

// As in T-01, run the compiled storage code as the actual app peer. Only the
// fixture supplies the lease connection; no pool or SQL crosses the barrel.
function exercise(code: string): string {
  return `
    import assert from 'node:assert/strict';
    import { Client } from 'pg';
    import { bindCandidateTransactions, instanceLockKey } from './src/storage/candidates.js';
    const connect = async () => {
      const client = new Client({ host:config.host, database:config.database, user:config.user });
      await client.connect();
      return client;
    };
    const holder = await connect();
    const key = [instanceLockKey];
    await holder.query('SELECT pg_advisory_lock($1::bigint)', key);
    const tx = bindCandidateTransactions(holder, config);
    const turn = { actorUserId:2, source:'agent_sdk', sessionId:'${session}', expectedGeneration:3, instanceEpoch:4 };
    const save = { ...turn, githubRepoId:7, title:"Title's 🦆", content:'Body' };
    const target = memoryId => ({ ...turn, actorUserId:3, memoryId, allowedRepoIds:[8,7] });
    const existing = async () => target((await holder.query('SELECT memory_id FROM public.memories')).rows[0].memory_id);
    try { ${code} } finally { await holder.end() }
  `;
}

const snapshot = `SELECT jsonb_build_array(
  (SELECT jsonb_agg(m ORDER BY memory_id) FROM public.memories m),
  (SELECT jsonb_agg(r ORDER BY revision_id) FROM public.memory_revisions r),
  (SELECT jsonb_agg(a ORDER BY audit_id) FROM public.audit_log a))`;

function hash(...fields: (string | number)[]): string {
  // PostgreSQL JSONB array text is ordered, escaped and comma-space separated.
  return createHash('sha256').update(`[${fields.map(v => JSON.stringify(v)).join(', ')}]`).digest('hex');
}

// Reconstruct the previous installed catalog in the disconnected fixture
// using the exact original definitions, grants and stored fingerprints.
function restorePriorCatalog(admin: (sql: string) => string) {
  const original = readFileSync('db/migrations/001_storage.sql', 'utf8');
  const tables = original.match(/CREATE TABLE public\.(?:broker|publish)_operations \([\s\S]*?\n\);/g);
  if (tables?.length !== 2) throw new Error('Expected both legacy definitions.');
  admin(`SET ROLE archon_owner;
    DROP INDEX public.session_tool_call_once, public.session_approval_once, public.session_publish_once;
    ${tables.join('\n')}
    GRANT SELECT, INSERT, UPDATE ON public.broker_operations, public.publish_operations TO archon_app;
    DELETE FROM public.schema_migrations WHERE name='session_evidence'`);
}

it('C-02: migrator upgrades the exact T-01 catalog without changing its checksum or accepting drift', async () => {
  await withStorage(({ admin, run }) => {
    restorePriorCatalog(admin);
    const baseline = `SELECT checksum,catalog_hash FROM public.schema_migrations WHERE name='001_storage'`;
    const original = admin(baseline);
    admin(`DROP FUNCTION public.guard_candidate() CASCADE;
           DELETE FROM public.schema_migrations WHERE name='candidates'`);
    const validate = 'await storage.validateMigrations(config)';
    const migrate = 'await storage.runMigrations(config)';
    expect(() => run('daemon', validate)).toThrow(/migration/i);
    admin('GRANT SELECT ON public.audit_log TO archon_app');
    expect(() => run('migrate', migrate)).toThrow(/drift/);
    admin('REVOKE SELECT ON public.audit_log FROM archon_app');
    run('migrate', migrate);
    run('migrate', migrate);
    run('daemon', validate);
    expect(admin(baseline)).toBe(original);
    admin("UPDATE public.schema_migrations SET checksum='invalid' WHERE name='candidates'");
    expect(() => run('daemon', validate)).toThrow(/checksum/);
    expect(() => run('migrate', migrate)).toThrow(/checksum/);
  });
});

it('C-02: offline upgrade drops both populated legacy tables and preserves Session history', async () => {
  await withStorage(({ admin, run }) => {
    const absent = `SELECT to_regclass('public.broker_operations') IS NULL
      AND to_regclass('public.publish_operations') IS NULL`;
    expect(admin(absent)).toBe('t');
    restorePriorCatalog(admin);
    admin(seed);
    admin(`INSERT INTO public.broker_operations
        (op_id,session_id,generation,actor_user_id,op_type,state,idempotency_key,payload)
        VALUES ('legacy','${session}',3,1,'push','uncertain','legacy','{}');
      INSERT INTO public.publish_operations
        (op_id,session_id,generation,actor_user_id,status,target_branch,base_sha)
        VALUES ('legacy','${session}',3,1,'approved','branch','old');
      INSERT INTO public.session_events(session_id,seq,generation,event_type,actor_user_id,redacted_text,source_repo_ids)
        VALUES ('${session}',1,3,'user',1,'keep this history','{7}');
      UPDATE public.sessions SET next_seq=2 WHERE session_id='${session}'`);
    const history = `SELECT row_to_json(s),row_to_json(e) FROM public.sessions s
      JOIN public.session_events e USING(session_id) WHERE s.session_id='${session}'`;
    const original = admin(history);
    expect(original).toContain('keep this history');
    const checksums = 'SELECT name,checksum,catalog_hash FROM public.schema_migrations ORDER BY name';
    const before = admin(checksums);
    const migrate = () => run('migrate', 'await storage.runMigrations(config)');
    const validate = () => run('daemon', 'await storage.validateMigrations(config)');
    expect(validate).toThrow(/Offline PostgreSQL migration required/);
    expect(admin('SELECT count(*) FROM public.broker_operations CROSS JOIN public.publish_operations')).toBe('1');
    migrate();
    migrate();
    validate();
    expect(admin(absent)).toBe('t');
    expect(admin(checksums)).toContain(before);
    expect(admin(history)).toBe(original);
    admin("UPDATE public.schema_migrations SET checksum='invalid' WHERE name='session_evidence'");
    expect(validate).toThrow(/checksum/);
    expect(migrate).toThrow(/checksum/);
  });
});

it('C-02: serializes metadata-only receipts, hashes, attributed history and audit on the lock holder', async () => {
  await withStorage(({ admin, run }) => {
    admin(seed);
    const first = run('daemon', exercise(`
      const result = await tx.saveCandidate(save);
      assert.deepEqual(result, {memoryId:result.memoryId, revision:1, status:'candidate'});
      console.log(result.memoryId);
    `));
    expect(first).toMatch(/^[a-f0-9-]{36}$/);
    const read = () => admin(`SELECT title,content,revision,status,content_hash,approval_digest,
      github_repo_id,created_by_user_id,source,session_id,generation,
      approved_by_user_id IS NULL AND embedding IS NULL AND embedding_actor_user_id IS NULL,
      embedding_state FROM public.memories`);
    function check(title: string, body: string, revision: number, status = 'candidate') {
      expect(read()).toBe([title, body, revision, status, hash(title, body), hash(title, body, 7, revision),
        7, 2, 'agent_sdk', session, 3, 't', 'skipped_unattributed'].join('|'));
    }
    check("Title's 🦆", 'Body', 1);
    run('daemon', exercise(`
      await tx.updateCandidate({...await existing(), title:'Next', content:'Body', reason:'explain'});
    `));
    check('Next', 'Body', 2);
    run('daemon', exercise(`await tx.updateCandidate({...await existing(), content:'New body'})`));
    check('Next', 'New body', 3);
    run('daemon', exercise(`
      const row = await existing();
      const receipts = await Promise.all([
        tx.updateCandidate({...row, content:'New body'}),
        tx.archiveCandidate({...row, reason:'retired'})
      ]);
      assert.deepEqual(receipts, [
        {memoryId:row.memoryId, revision:4, status:'candidate'},
        {memoryId:row.memoryId, revision:5, status:'archived'}
      ]);
    `));
    check('Next', 'New body', 5, 'archived');
    expect(admin(`SELECT version,title,content,status,actor_user_id,reason FROM public.memory_revisions
      WHERE memory_id='${first}' AND github_repo_id=7 AND source='agent_sdk'
        AND session_id='${session}' AND generation=3 ORDER BY version`)).toBe([
      "1|Title's 🦆|Body|candidate|2|", '2|Next|Body|candidate|3|explain',
      '3|Next|New body|candidate|3|', '4|Next|New body|candidate|3|', '5|Next|New body|archived|3|retired',
    ].join('\n'));
    expect(admin(`SELECT action,actor_user_id,details FROM public.audit_log
      WHERE target_type='memory' AND target_id='${first}' AND session_id='${session}' AND generation=3
      ORDER BY details->>'revision'`)).toBe(['save', 'update', 'update', 'update', 'archive'].map(
      (op, i) => `candidate.${op}|${i ? 3 : 2}|{"source": "agent_sdk", "revision": ${i + 1}}`,
    ).join('\n'));
  });
});

it('C-02: stale, recovery, invalid text, scope and status denials leave all three tables unchanged', async () => {
  await withStorage(({ admin, run }) => {
    admin(seed);
    run('daemon', exercise('await tx.saveCandidate(save)'));
    function unchanged(code: string) {
      const before = admin(snapshot);
      run('daemon', exercise(`const row = await existing(); ${code}`));
      expect(admin(snapshot)).toBe(before);
    }
    const denyAll = `
      const deny = async (context, code) => {
        await assert.rejects(tx.saveCandidate({...save,...context}), {code});
        await assert.rejects(tx.updateCandidate({...row,content:'changed',...context}), {code});
        await assert.rejects(tx.archiveCandidate({...row,reason:'retired',...context}), {code});
      };
    `;
    unchanged(`${denyAll}
      await deny({expectedGeneration:2}, 'GENERATION_STALE');
      await deny({instanceEpoch:3}, 'GENERATION_STALE');
      await deny({sessionId:crypto.randomUUID()}, 'GENERATION_STALE');
      await deny({source:'human_ui'}, 'VALIDATION_ERROR');
      await deny({actorUserId:0}, 'VALIDATION_ERROR');
      await deny({status:'approved'}, 'VALIDATION_ERROR');
      await assert.rejects(tx.saveCandidate({...save,githubRepoId:8}), {code:'REPO_ACCESS_DENIED'});
      for (const allowedRepoIds of [[],[8]]) {
        await assert.rejects(tx.updateCandidate({...row,allowedRepoIds,content:'x'}), {code:'REPO_ACCESS_DENIED'});
        await assert.rejects(tx.archiveCandidate({...row,allowedRepoIds,reason:'x'}), {code:'REPO_ACCESS_DENIED'});
      }
      for (const value of ['ghu_canary','ghp_canary','github_pat_canary','-----BEGIN RSA PRIVATE KEY-----',
                           'password=canary','x'.repeat(65537),'a-'.repeat(32768),'']) {
        for (const call of [
          tx.saveCandidate({...save,title:value}), tx.saveCandidate({...save,content:value}),
          tx.updateCandidate({...row,content:'edited',reason:value}), tx.archiveCandidate({...row,reason:value})
        ]) await assert.rejects(call, e => e.code === 'VALIDATION_ERROR' && !e.message.includes('canary'));
      }
    `);
    admin("UPDATE public.memories SET title='password=canary'");
    unchanged(`
      await assert.rejects(tx.updateCandidate({...row,content:'changed'}), {code:'VALIDATION_ERROR'});
      await assert.rejects(tx.archiveCandidate({...row,reason:'retired'}), {code:'VALIDATION_ERROR'});
    `);
    admin("UPDATE public.memories SET title='safe',content='password=canary'");
    unchanged(`await assert.rejects(tx.archiveCandidate({...row,reason:'retired'}), {code:'VALIDATION_ERROR'})`);
    admin("UPDATE public.memories SET content='safe'");
    admin('UPDATE public.sessions SET github_repo_id=9');
    unchanged(`
      await assert.rejects(tx.updateCandidate({...row,content:'changed'}), {code:'REPO_ACCESS_DENIED'});
      await assert.rejects(tx.archiveCandidate({...row,reason:'retired'}), {code:'REPO_ACCESS_DENIED'});
    `);
    admin('UPDATE public.sessions SET github_repo_id=7; UPDATE public.system_state SET recovery_mode=true');
    unchanged(`${denyAll} await deny({}, 'RECOVERY_MODE_BLOCKED')`);
    admin('UPDATE public.system_state SET recovery_mode=false');
    for (const status of ['approved', 'archived', 'remediated']) {
      admin(`UPDATE public.memories SET status='${status}'`);
      unchanged(`
        await assert.rejects(tx.updateCandidate({...row,content:'changed'}), {code:'REPO_ACCESS_DENIED'});
        await assert.rejects(tx.archiveCandidate({...row,reason:'retired'}), {code:'REPO_ACCESS_DENIED'});
      `);
    }
  });
});

it('C-02/A-05: failure at audit after revision rolls back save, edit and archive; statement limit is 5s', async () => {
  await withStorage(({ admin, run }) => {
    admin(seed);
    run('daemon', exercise('await tx.saveCandidate(save)'));
    admin(`CREATE FUNCTION public.fail_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT FROM public.memory_revisions WHERE memory_id=NEW.target_id::uuid
                       AND version=(NEW.details->>'revision')::int) THEN RAISE EXCEPTION 'missing revision'; END IF;
        IF NEW.actor_user_id=5 THEN PERFORM pg_sleep(10); END IF;
        RAISE EXCEPTION 'fixture canary' USING ERRCODE='23514';
      END $$;
      CREATE TRIGGER fail_history BEFORE INSERT ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.fail_history()`);
    const before = admin(snapshot);
    run('daemon', exercise(`
      const row = await existing();
      const failed = e => e.message.includes('23514') && !e.message.includes('canary');
      await assert.rejects(tx.saveCandidate(save), failed);
      await assert.rejects(tx.updateCandidate({...row,content:'edit'}), failed);
      await assert.rejects(tx.archiveCandidate({...row,reason:'gone'}), failed);
      await assert.rejects(tx.saveCandidate({...save,actorUserId:5}), /57014/);
    `));
    expect(admin(snapshot)).toBe(before);
  });
});

it('A-05: contended candidate times out before locking fences and cannot overwrite a racing approval', async () => {
  await withStorage(({ admin, run }) => {
    admin(seed);
    run('daemon', exercise('await tx.saveCandidate(save)'));
    const before = admin(snapshot);
    run('daemon', exercise(`
      const row = await existing();
      const other = await connect();
      const blocked = async () => {
        for (let i=0; i<50; i++) {
          const res = await other.query('SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND pid=$1) AS waiting',
                                        [holder.processID]);
          if (res.rows[0].waiting) return;
          await new Promise(resolve => setTimeout(resolve,10));
        }
        assert.fail('holder not blocked');
      };
      try {
        await other.query('BEGIN');
        await other.query('SELECT FROM public.memories FOR UPDATE');
        const start = performance.now();
        const wait = assert.rejects(tx.updateCandidate({...row,content:'late'}), /55P03/);
        await blocked();
        const scope = [8];
        const queue = Array.from({length:16}, () =>
          assert.rejects(tx.archiveCandidate({...row,allowedRepoIds:scope,reason:'denied'}), {code:'REPO_ACCESS_DENIED'}));
        scope.push(7);
        await assert.rejects(tx.saveCandidate(save), /queue full/);
        await other.query('SELECT FROM public.sessions FOR UPDATE NOWAIT');
        await other.query('SELECT FROM public.system_state FOR UPDATE NOWAIT');
        await wait;
        assert.ok(performance.now() - start < 2000);
        await other.query('ROLLBACK');
        await Promise.all(queue);
      } finally { await other.end() }
    `));
    expect(admin(snapshot)).toBe(before);
    run('daemon', exercise(`
      const row = await existing();
      const other = await connect();
      try {
        await other.query('BEGIN');
        await other.query("UPDATE public.memories SET status='approved', approved_by_user_id=1");
        const denied = assert.rejects(tx.archiveCandidate({...row,reason:'lost race'}), {code:'REPO_ACCESS_DENIED'});
        await other.query('SELECT pg_sleep(0.1)');
        await other.query('COMMIT');
        await denied;
      } finally { await other.end() }
    `));
    expect(admin(`SELECT status, revision, (SELECT count(*) FROM public.memory_revisions),
      (SELECT count(*) FROM public.audit_log) FROM public.memories`)).toBe('approved|1|1|1');
  });
});

it('A-05: watchdog rolls back in-flight work; admission expiry leaves a healthy holder usable', async () => {
  await withStorage(({ admin, run }) => {
    admin(seed);
    const empty = admin(snapshot);
    // Two separate statements each fit within 5s, but together exceed 6s.
    admin(`CREATE FUNCTION public.slow_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(3.2); RETURN NEW; END $$;
      CREATE TRIGGER slow_memory BEFORE INSERT ON public.memories
        FOR EACH ROW EXECUTE FUNCTION public.slow_write();
      CREATE TRIGGER slow_audit BEFORE INSERT ON public.audit_log
        FOR EACH ROW EXECUTE FUNCTION public.slow_write()`);
    run('daemon', exercise(`
      const [active, queued] = await Promise.allSettled([tx.saveCandidate(save),tx.saveCandidate(save)]);
      assert.equal(active.status,'rejected');
      assert.equal(queued.status,'rejected');
      await assert.rejects(tx.saveCandidate(save), /lock lost/);
    `));
    admin('DROP TRIGGER slow_audit ON public.audit_log');
    expect(admin(snapshot)).toBe(empty);
    run('daemon', exercise(`
      const results = await Promise.allSettled([tx.saveCandidate(save),tx.saveCandidate(save),tx.saveCandidate(save)]);
      assert.deepEqual(results.map(r => r.status), ['fulfilled','fulfilled','rejected']);
      assert.match(results[2].reason.message, /admission expired/);
      await tx.saveCandidate({...save, content:'x'.repeat(65536)});
    `));
    expect(admin(`SELECT count(*), (SELECT count(*) FROM public.memory_revisions),
      (SELECT count(*) FROM public.audit_log) FROM public.memories`)).toBe('3|3|3');
  });
});

it('C-02: loss before commit discards queued work; lost commit acknowledgement reconciles exactly once', async () => {
  await withStorage(({ admin, run }) => {
    admin(seed);
    const empty = admin(snapshot);
    run('daemon', exercise(`
      await holder.query('SELECT pg_advisory_unlock($1::bigint)', key);
      await assert.rejects(tx.saveCandidate(save), /lock/i);
      await holder.query('SELECT pg_advisory_lock($1::bigint)', key);
      await assert.rejects(tx.saveCandidate(save), /lock/i);
    `));
    expect(admin(snapshot)).toBe(empty);
    for (const committed of [false, true]) {
      run('daemon', exercise(`
        const query = holder.query.bind(holder);
        let reached = 0;
        holder.query = async (sql,...args) => {
          if (sql !== 'COMMIT') return query(sql,...args);
          const counts = await query('SELECT (SELECT count(*)::int FROM public.memories) AS m, ' +
                                     '(SELECT count(*)::int FROM public.memory_revisions) AS r');
          assert.deepEqual(counts.rows[0], {m:1,r:1});
          reached++;
          if (${committed}) await query(sql);
          await holder.end();
          throw new Error('lost acknowledgement');
        };
        const [first, queued] = await Promise.allSettled([tx.saveCandidate(save),tx.saveCandidate(save)]);
        assert.equal(reached,1);
        assert.equal(queued.status,'rejected');
        assert.equal(first.status,${committed} ? 'fulfilled' : 'rejected');
        if (${committed}) assert.equal(first.value.revision,1);
        await assert.rejects(tx.saveCandidate(save));
      `));
      if (!committed) expect(admin(snapshot)).toBe(empty);
    }
    expect(admin(`SELECT count(*), (SELECT count(*) FROM public.memory_revisions),
      (SELECT count(*) FROM public.audit_log) FROM public.memories`)).toBe('1|1|1');

    // Lose the acknowledgement while PostgreSQL is inside COMMIT, before
    // the revision is visible on the separate reconciliation connection.
    admin(`CREATE FUNCTION public.delay_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(CASE WHEN NEW.actor_user_id=5 THEN 1.8 ELSE 0.5 END); RETURN NEW; END $$;
      CREATE CONSTRAINT TRIGGER delay_commit AFTER INSERT ON public.audit_log
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.delay_commit()`);
    const loseCommit = `
      const query = holder.query.bind(holder);
      const observer = await connect();
      let inFlight = false;
      holder.query = async (sql,...args) => {
        if (sql !== 'COMMIT') return query(sql,...args);
        const commit = query(sql).then(() => 'acknowledged', () => 'disconnected');
        for (let i=0; i<50; i++) {
          const active = await observer.query(
            "SELECT FROM pg_stat_activity WHERE pid=$1 AND query='COMMIT' AND wait_event='PgSleep'",
            [holder.processID]);
          if (active.rowCount) {
            inFlight = true;
            throw new Error('lost connection during commit');
          }
          await new Promise(resolve => setTimeout(resolve,10));
        }
        assert.fail(await commit);
      };
    `;
    run('daemon', exercise(`${loseCommit}
      try {
        const receipt = await tx.saveCandidate(save);
        assert.equal(inFlight,true);
        assert.equal(receipt.revision,1);
      } finally { await observer.end() }
    `));
    expect(admin(`SELECT count(*), (SELECT count(*) FROM public.memory_revisions),
      (SELECT count(*) FROM public.audit_log) FROM public.memories`)).toBe('2|2|2');
    run('daemon', exercise(`${loseCommit}
      try {
        const [result] = await Promise.allSettled([tx.saveCandidate({...save,actorUserId:5})]);
        assert.equal(inFlight,true);
        assert.equal(result.status,'rejected');
        const err = result.reason;
        assert.ok(err instanceof storage.CandidateCommitUnconfirmedError);
        assert.deepEqual(Object.keys(err.details).sort(), ['memoryId','revisionId']);
        await observer.query('SELECT pg_sleep(1)');
        const confirmed = await err.reconcile();
        assert.deepEqual(confirmed, {memoryId:err.details.memoryId,revision:1,status:'candidate'});
        const witness = await observer.query('SELECT FROM public.memory_revisions WHERE memory_id=$1 AND revision_id=$2',
          [err.details.memoryId,err.details.revisionId]);
        assert.equal(witness.rowCount,1);
        await assert.rejects(tx.saveCandidate(save), /lock lost/);
      } finally { await observer.end() }
    `));
    expect(admin(`SELECT count(*), (SELECT count(*) FROM public.memory_revisions),
      (SELECT count(*) FROM public.audit_log) FROM public.memories`)).toBe('3|3|3');
  });
});
