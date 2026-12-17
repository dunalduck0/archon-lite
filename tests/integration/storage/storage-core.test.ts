import { expect, it } from 'vitest';
import { withStorage } from './fixture.js';

it('C-02: repeatable offline bootstrap and migrations preserve data and both embedding schemas', async () => {
  await withStorage(({ admin, run, denied, peer }) => {
    admin('UPDATE public.system_state SET instance_epoch=42');
    run('bootstrap', 'await storage.bootstrapRolesAndSchema(config)');
    run('migrate', 'await storage.runMigrations(config); await storage.runMigrations(config)');
    run('daemon', 'await storage.validateMigrations(config)');
    expect(admin('SELECT instance_epoch FROM public.system_state')).toBe('42');
    expect(admin(`SELECT count(*) FROM pg_extension WHERE extname IN ('vector','pg_trgm')`)).toBe('2');
    for (const table of ['memories', 'searchable_messages']) {
      expect(admin(`SELECT format_type(atttypid,atttypmod) FROM pg_attribute
        WHERE attrelid='public.${table}'::regclass AND attname='embedding'`)).toBe('vector(1024)');
      expect(admin(`SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
        AND table_name='${table}' AND column_name IN
        ('embedding_actor_user_id','embedding_profile','embedding_state','content_hash')`)).toBe('4');
    }
    const session = 'ca92f16c-f641-4dbb-95b9-84e2426ba162';
    admin(`INSERT INTO public.sessions(session_id,title,github_repo_id,repo_full_name,base_branch,created_by_user_id)
      VALUES ('${session}','Title',7,'org/repo','main',1);
      INSERT INTO public.session_turns(session_id,generation,instance_epoch,actor_user_id,finalized_at)
      VALUES ('${session}',1,42,1,now()),('${session}',2,42,1,now());
      INSERT INTO public.session_events(session_id,seq,generation,event_type,redacted_text,source_repo_ids,metadata)
      VALUES ('${session}',1,1,'message','safe','{7}','{"private":true}'),
             ('${session}',2,2,'message','excluded','{7,8}','{}'),
             ('${session}',3,1,'message',repeat('x',8193),'{7}','{}')`);
    expect(denied('daemon', `INSERT INTO public.searchable_messages
      (session_id,seq,generation,github_repo_id,content,content_hash,source_repo_ids,embedding_state)
      VALUES ('${session}',1,1,7,'test','hash','{7}','unknown')`)).toMatch(/23514/);
    expect(denied('daemon', `INSERT INTO public.memories
      (title,content,content_hash,approval_digest,embedding_state)
      VALUES ('title','body','hash','digest','unknown')`)).toMatch(/23514/);
    const vector = `[1${',0'.repeat(1023)}]`;
    const insert = `INSERT INTO public.memories
      (title,content,content_hash,approval_digest,status,embedding_state,embedding_profile,embedding_actor_user_id,embedding)
      VALUES ('title','body','hash','digest','approved','embedded','test:v1',1,$1)`;
    const write = (value: string) => `PREPARE embed(public.vector) AS ${insert}; EXECUTE embed('${value}')`;
    peer.query('archon-lite', 'archon_app', write(vector));
    expect(admin('SELECT vector_dims(embedding) FROM public.memories')).toBe('1024');
    expect(denied('daemon', write(vector.replace('1','0')))).toMatch(/23514/);
    expect(denied('daemon', write('[1,0]'))).toMatch(/22000|22023/);
    const read = (repo: number, limit: number) => run('daemon', `
      console.log(JSON.stringify(await storage.readSessionLog(config, {
        sessionId:'${session}', allowedRepoIds:[${repo}], afterSeq:0, limit:${limit}
      })))`);
    expect(read(7, 10)).toBe('[]');
    admin('UPDATE public.system_state SET recovery_mode=false');
    expect(JSON.parse(read(7, 10))).toEqual([
      { seq: 1, eventType: 'message', redactedText: 'safe' },
      { seq: 3, eventType: 'message', redactedText: '[oversized]' },
    ]);
    expect(read(8, 10)).toBe('[]');
    expect(() => read(7, 101)).toThrow(/ValidationError/);
  });
});

type Fixture = Parameters<Parameters<typeof withStorage>[0]>[0];
const machine = '0123456789abcdef0123456789abcdef';
const state = '/opt/state';
const controls = '/opt/controls';
const marker = `${controls}/restore`;
const fs = `import * as fs from 'node:fs';`;
const provision = `storage.initializeStateDirectorySentinel('${state}',storage.deriveHostId())`;
const verify = `storage.verifyStateDirectorySentinel('${state}',storage.deriveHostId())`;

function setup(db: Fixture) {
  const root = (code: string) => db.run('daemon', fs + code, 'root');
  root(`
    fs.writeFileSync('/etc/machine-id','${machine}\\n');
    for (const [path,uid,mode] of [['${state}',${db.peer.uid('archon-lite')},0o700],
      ['${controls}',${db.peer.uid('archon-admin')},0o750]]) {
      fs.mkdirSync(path);
      fs.chownSync(path,uid,fs.statSync(config.host).gid);
      fs.chmodSync(path,mode);
    }
  `);
  db.run('daemon', provision);
  const identity = db.run('daemon', `console.log(storage.recoveryControlIdentity('${marker}'))`);
  db.admin(`INSERT INTO public.browser_sessions(browser_session_id,github_user_id,github_login,
      cookie_hash,csrf_hash,auth_epoch,expires_at,revoked_at)
    SELECT id,CASE WHEN id='other' THEN 2 ELSE 1 END,'owner',id,'csrf',
      CASE WHEN id='stale' THEN 0 ELSE 1 END,
      now()+CASE WHEN id='expired' THEN interval '-1 day' ELSE interval '1 day' END,
      CASE WHEN id='revoked' THEN now() END
    FROM unnest(ARRAY['ok','other','revoked','stale','expired']) id;
    UPDATE public.system_state SET auth_epoch=1`);
  const prelude = `
    ${fs}
    import assert from 'node:assert/strict';
    import { Client } from 'pg';
    const open = (overrides={}) => storage.openStorage(config,{
      stateDir:'${state}',markerPath:'${marker}',controlIdentity:${JSON.stringify(identity)},
      verifyPriorShutdown:async()=>true, verifyReconciliation:async()=>true,...overrides
    });
    const exit = (s,id='ok',authEpoch=1) =>
      s.exitRecoveryMode(1,'Reconciled',{browserSessionId:id,authEpoch});
    const create = {title:'Title',githubRepoId:7,repoFullName:'org/repo',baseBranch:'main',
      createdByUserId:1,githubLogin:'owner',displayName:'Test Name'};
    const scope = {actorUserId:1,allowedRepoIds:[7],limit:100};
    const peer = new Client({host:config.host,user:config.user,database:config.database});
    await peer.connect();
    const query = async sql => (await peer.query(sql)).rows;
  `;
  const run = (code: string, overrides = '{}') => db.run('daemon', prelude + `
    const store=await open(${overrides});
    const {sessions:s,broker:b,clock:c,candidates}=store;
    try { ${code} } finally { await store.close(); await peer.end() }
  `);
  const start = () => run(`assert.equal((await exit(s)).recoveryMode,false)`);
  return { root, run, start, prelude };
}

it('A-12 recovery_mode: exclusive state provisioning, distinct UIDs, stable crash reclaim and authenticated exit', async () => {
  await withStorage(db => {
    const { run, root, prelude } = setup(db);
    const host = db.run('daemon', 'console.log(storage.deriveHostId())');
    expect(host).not.toContain(machine);
    expect(db.run('daemon', 'console.log(storage.deriveHostId())')).toBe(host);
    expect(() => db.run('daemon', provision)).toThrow();
    const stat = `${fs}const f='${state}/'+fs.readdirSync('${state}')[0]; console.log(fs.statSync(f).mtimeMs)`;
    const before = db.run('daemon', stat);
    db.run('daemon', verify);
    expect(db.run('daemon', stat)).toBe(before);
    for (const user of ['archon-admin','archon-migrator']) {
      expect(() => db.run('daemon', fs + `fs.readdirSync('${state}')`, user)).toThrow(/EACCES/);
      expect(() => db.run('daemon', provision, user)).toThrow();
    }
    expect(() => db.run('daemon', fs + `fs.writeFileSync('${marker}','x')`)).toThrow(/EACCES/);
    for (const check of ['verifyPriorShutdown','verifyReconciliation']) {
      run('await assert.rejects(exit(s),/recover/i)', `{${check}:async()=>false}`);
    }
    run(`
      assert.ok((await s.getRecoveryModeState()).recoveryMode);
      await assert.rejects(open());
      await assert.rejects(s.createSession(create));
      for(const id of ['fake','revoked','expired','other','stale']) await assert.rejects(exit(s,id));
      await assert.rejects(exit(s,'ok',0));
      assert.equal((await exit(s)).recoveryMode,false);
    `);
    const epoch = Number(db.admin('SELECT instance_epoch FROM public.system_state'));
    expect(db.admin('SELECT host_id FROM public.instance_leases')).toBe(host);
    for (const table of ['instance_leases','system_state','audit_log']) {
      expect(db.admin(`SELECT jsonb_agg(t) FROM public.${table} t`)).not.toContain(machine);
    }
    expect(db.run('daemon', fs + `console.log(fs.readFileSync('${state}/'+fs.readdirSync('${state}')[0],'utf8'))`))
      .not.toContain(machine);
    db.run('daemon', prelude + `const store=await open(); process.exit(0)`);
    run(`const info=await s.getRecoveryModeState(); assert.equal(info.recoveryMode,false);
      assert.equal(info.instanceEpoch,${epoch + 2})`);
    db.run('daemon', fs + `fs.writeFileSync('${marker}','x')`, 'archon-admin');
    for (const action of [`unlinkSync('${marker}')`,`renameSync('${marker}','${marker}2')`]) {
      expect(() => db.run('daemon', fs + `fs.${action}`)).toThrow(/EACCES/);
    }
    run('assert.ok((await s.getRecoveryModeState()).recoveryMode); await assert.rejects(exit(s))');
    root(`fs.unlinkSync('${marker}');fs.symlinkSync('/nonexistent','${marker}')`);
    run('await assert.rejects(exit(s))');
    root(`fs.unlinkSync('${marker}')`);
    run(`await exit(s)`);
    db.admin('UPDATE public.system_state SET restore_epoch=restore_epoch+1');
    run('assert.ok((await s.getRecoveryModeState()).recoveryMode); await exit(s)');
    db.admin('UPDATE public.instance_leases SET instance_epoch=0');
    run('assert.ok((await s.getRecoveryModeState()).recoveryMode)');
  });
});

it('A-12 recovery_mode: a safely recreated daemon directory alone does not block same-host reclaim', async () => {
  await withStorage(db => {
    const { run, root, start } = setup(db);
    start();
    const epoch = Number(db.admin('SELECT instance_epoch FROM public.system_state'));
    root(`
      const dir=fs.statSync('${state}');
      fs.renameSync('${state}','${state}.previous');
      fs.mkdirSync('${state}',{mode:0o700});
      fs.chownSync('${state}',dir.uid,dir.gid);
    `);
    run(`
      const info=await s.getRecoveryModeState();
      assert.equal(info.recoveryMode,false);
      assert.equal(info.instanceEpoch,${epoch + 1});
      assert.deepEqual(fs.readdirSync('${state}'),[]);
      fs.writeFileSync('${state}/.archon-lite-state','obsolete',{mode:0o600});
      fs.writeFileSync('${state}/existing','keep');
    `);
    run(`
      assert.equal((await s.getRecoveryModeState()).recoveryMode,false);
      assert.equal(fs.readFileSync('${state}/.archon-lite-state','utf8'),'obsolete');
      assert.equal(fs.readFileSync('${state}/existing','utf8'),'keep');
    `);
    db.run('daemon', fs + `fs.writeFileSync('${marker}','restore')`, 'archon-admin');
    run('assert.ok((await s.getRecoveryModeState()).recoveryMode); await assert.rejects(exit(s))');
  });
});

it('A-12 recovery_mode: changed host, sentinel, directory or controls cannot be silently rebound', async () => {
  await withStorage(db => {
    const { run, root, start } = setup(db);
    start();
    const old = db.admin('SELECT host_id FROM public.instance_leases');
    const reject = (change: string, undo: string) => {
      root(change);
      run(`assert.ok((await s.getRecoveryModeState()).recoveryMode); await assert.rejects(exit(s),error=>{
        assert.doesNotMatch(error.stack+JSON.stringify(error),/${machine}|${'a'.repeat(32)}/);
        return error.name==='RecoveryModeBlockedError';
      })`);
      expect(db.admin('SELECT host_id FROM public.instance_leases')).toBe(old);
      root(undo);
      start();
    };
    const restore = `fs.writeFileSync('/etc/machine-id','${machine}')`;
    reject(`fs.writeFileSync('/etc/machine-id','${'a'.repeat(32)}')`, restore);
    reject(`fs.unlinkSync('/etc/machine-id')`, restore);
    reject(`fs.writeFileSync('/etc/machine-id','invalid')`, restore);
    reject(`fs.writeFileSync('/etc/machine-id',Buffer.from('${machine}').map(byte=>byte|128))`, restore);
    for (const path of [state, controls]) {
      const move = `fs.renameSync('${path}','${path}.old');`;
      const back = `fs.renameSync('${path}.old','${path}')`;
      reject(move, back);
      reject(move + `fs.symlinkSync('${path}.old','${path}')`, `fs.unlinkSync('${path}');${back}`);
      reject(`fs.chmodSync('${path}',0o777)`, `fs.chmodSync('${path}',${path === state ? '0o700' : '0o750'})`);
      const replace = move + `const dir=fs.statSync('${path}.old'); fs.mkdirSync('${path}');
        fs.chownSync('${path}',dir.uid,dir.gid); fs.chmodSync('${path}',dir.mode & 511);`;
      reject(replace, `fs.rmdirSync('${path}');${back}`);
      if (path === state) {
        reject(replace + `const file=fs.readdirSync('${path}.old')[0];
          fs.copyFileSync('${path}.old/'+file,'${path}/'+file);
          fs.chownSync('${path}/'+file,dir.uid,dir.gid);`,
        `fs.unlinkSync('${path}/'+fs.readdirSync('${path}')[0]);fs.rmdirSync('${path}');${back}`);
      }
    }
  });
});

it('C-02/C-06: serialized human replay, scoped projections and atomic durable publication', async () => {
  await withStorage(db => {
    const { run, start } = setup(db);
    start();
    run(`
      const {sessionId}=await s.createSession(create);
      const lease=await s.acquireGenerationLease(sessionId,1);
      const append=(lease,text,extra={})=>s.appendSessionEvent({sessionId,lease,actorUserId:1,
        eventType:'assistant',text,indexForSearch:true,sourceRepoIds:[7,8],...extra});
      const secret='ghp_'+'z'.repeat(32);
      await Promise.all(Array.from({length:6},()=>append(lease,secret,
        {metadata:{nested:[{accessToken:'hidden'},secret],password:['hidden'],secret:{value:'hidden'}}})));
      const human=()=>s.readSessionEvents(sessionId,0,200,{mode:'all_human_shared'});
      const read=(allowedRepoIds=[7,8],afterSeq=0)=>s.getAgentSessionEvents({...scope,sessionId,allowedRepoIds,afterSeq});
      const log=(allowedRepoIds=[7,8])=>storage.readSessionLog(config,{sessionId,allowedRepoIds,afterSeq:0,limit:100});
      await assert.rejects(append(lease,'x',{metadata:{value:'a-'.repeat(16000)}}),{name:'ValidationError'});
      await assert.rejects(append(lease,'x',{metadata:{value:Array(16).fill('x'.repeat(5000))}}),{name:'ValidationError'});
      await assert.rejects(append(lease,'x',{metadata:{value:'\\n'.repeat(33000)}}),{name:'ValidationError'});
      const rows=await human();
      assert.deepEqual(rows.map(x=>x.seq),[1,2,3,4,5,6]);
      assert.ok(!JSON.stringify(rows).includes('hidden')&&!JSON.stringify(rows).includes(secret));
      assert.ok(!(await query('SELECT metadata,redacted_text FROM public.session_events'))
        .some(r=>JSON.stringify(r).includes('hidden')||JSON.stringify(r).includes(secret)));
      assert.deepEqual(await read(),[]);
      assert.deepEqual(await log(),[]);
      assert.deepEqual(await query('SELECT content FROM public.searchable_messages'),[]);
      await Promise.all([read().then(r=>assert.deepEqual(r,[])),s.taintTurn(lease)]);
      assert.deepEqual(await read(),[]);
      assert.deepEqual(await log(),[]);
      await assert.rejects(s.finalizeCleanTurn(lease));
      const clean=await s.acquireGenerationLease(sessionId,1);
      await assert.rejects(append(lease,'late'));
      await append(clean,'ok',{sourceRepoIds:[7]}); await append(clean,'x'.repeat(9216));
      assert.deepEqual(await read(),[]);
      const [during]=await Promise.all([read(),s.finalizeCleanTurn(clean)]);
      assert.ok(during.length===0||during.length===2);
      assert.deepEqual((await read()).map(x=>x.seq),[7,8]);
      assert.deepEqual((await read())[0].sourceRepoIds,[7,8]);
      assert.deepEqual(await log([7]),[]);
      assert.deepEqual((await log()).map(x=>x.seq),[7,8]);
      assert.equal((await query('SELECT max(octet_length(content)) n FROM public.searchable_messages'))[0].n,9216);
      assert.deepEqual((await read([7,8],7)).map(x=>x.seq),[8]);
      assert.deepEqual(await read([7]),[]);
      assert.deepEqual(await read([]),[]);
      const replay=allowedRepoIds=>s.readSessionEvents(sessionId,0,100,{mode:'repo_filtered',allowedRepoIds});
      assert.equal((await replay([7,8])).length,2);
      assert.deepEqual(await replay([7]),[]);
      for (const ids of [Array(4097).fill(7),'7']) await assert.rejects(replay(ids),{name:'ValidationError'});
      assert.ok(!('metadata' in (await read())[0]));
      assert.equal((await query('SELECT content FROM public.searchable_messages')).length,2);
      await assert.rejects(s.taintTurn(clean));
      await assert.rejects(append(clean,'late'));
      for(const extra of [{candidateDerived:true},{metadata:{tool:'save_memory',memory_id:'abc',content:'private'}}]){
        const next=await s.acquireGenerationLease(sessionId,1);
        await append(next,'private',extra); await assert.rejects(s.finalizeCleanTurn(next));
      }
      const unfinished=await s.acquireGenerationLease(sessionId,1);
      await append(unfinished,'not final');
      assert.equal((await read()).length,2);
      assert.equal((await human()).length,11);
      console.log(sessionId);
    `);
    run(`
      const [{sessionId}]=await s.listSessions();
      const old={sessionId,holderUserId:1,generation:5,instanceEpoch:2,acquiredAt:new Date().toISOString()};
      await assert.rejects(s.finalizeCleanTurn(old));
      assert.equal((await s.getAgentSessionEvents({...scope,sessionId,afterSeq:0,allowedRepoIds:[7,8]})).length,2);
      assert.equal((await query('SELECT content FROM public.searchable_messages')).length,2);
    `);
  });
});

it('C-02: projection bounds, stable pagination, filters and inventory-only repositories', async () => {
  await withStorage(db => {
    const { run, start } = setup(db);
    start();
    run(`
      await s.createSession(create); await s.createSession({...create,title:'second'});
      const list=async extra=>s.listAgentSessions({...scope,...extra});
      for(const filter of [{actor:'owner'},{actor:'Test Name'},{repo:'org/repo'},{repo:'repo'},
        {status:'active'},{since:'2000-01-01T00:00:00Z',until:'2100-01-01T00:00:00Z'}])
        assert.equal((await list(filter)).sessions.length,2);
      for(const filter of [{actor:'test2'},{repo:'other'},{status:'closed'},{allowedRepoIds:[]},
        {allowedRepoIds:[8]},{until:'2000-01-01T00:00:00Z'}]) assert.deepEqual((await list(filter)).sessions,[]);
      for(const bad of [{cursor:'bad'},{since:'invalid'},{limit:101},{actor:''},{repo:'x'.repeat(999)}])
        await assert.rejects(list(bad));
      const page=await list({limit:1});
      const next=await list({limit:1,cursor:page.nextCursor});
      assert.notEqual(page.sessions[0].sessionId,next.sessions[0].sessionId);
      assert.equal(next.nextCursor,undefined);
    `);
    db.admin(`INSERT INTO public.memories(github_repo_id,title,content,content_hash,approval_digest)
      VALUES (11,'title','content','hash','digest');
      INSERT INTO public.pr_watches(session_id,github_repo_id,repo_full_name,pr_number,actor_user_id,next_poll_at)
      SELECT session_id,12,'o/r',3,1,now() FROM public.sessions LIMIT 1;
      INSERT INTO public.sessions(title,github_repo_id,repo_full_name,base_branch,created_by_user_id)
      SELECT repeat('x',1900),7,'org/repo','main',1 FROM generate_series(1,110)`);
    run(`
      assert.deepEqual(await s.listInstanceRepoIds(),[7,11,12]);
      const ids=new Set(); let cursor;
      do{
        const page=await s.listAgentSessions({...scope,cursor});
        assert.ok(Buffer.byteLength(JSON.stringify(page))<=65536&&page.sessions.length<=100);
        for(const r of page.sessions){assert.ok(!ids.has(r.sessionId));ids.add(r.sessionId)}
        cursor=page.nextCursor;
      }while(cursor);
      assert.equal(ids.size,112);
      assert.equal((await s.listSessions({limit:200})).length,112);
    `);
  });
});

it('C-02: mask descriptive data at storage boundaries without rewriting broker targets or counters', async () => {
  await withStorage(db => {
    const { run, start } = setup(db);
    start();
    run(`
      const canary='ghp_'+'z'.repeat(32);
      const harmless={tokenCount:11,passwordRequired:true,credentialType:'oauth',secretary:'owner'};
      const nested=[{accessToken:'opaque','X-API-Key':'opaque',db_password:{value:'opaque'},
        refresh_token:['opaque'],Authorization:'opaque',sessionCookie:'opaque'},canary];
      const metadata={...harmless,nested};
      const expected={...harmless,nested:[Object.fromEntries(Object.keys(nested[0]).map(k=>[k,'[REDACTED]'])),'[REDACTED]']};
      const {sessionId}=await s.createSession({...create,title:'task '+canary});
      const lease=await s.acquireGenerationLease(sessionId,1);
      const event=await s.appendSessionEvent({sessionId,lease,eventType:'assistant',actorUserId:1,
        sourceRepoIds:[7],text:canary,metadata,indexForSearch:true});
      assert.deepEqual(event.metadata,expected);
      assert.deepEqual(metadata.nested,nested);
      assert.equal(nested[0].accessToken,'opaque');
      assert.equal(event.redactedText,'[REDACTED]');
      const [stored]=await query("SELECT redacted_text,metadata->'data' AS data FROM public.session_events");
      assert.deepEqual(stored,{redacted_text:'[REDACTED]',data:expected});
      await s.appendAuditLog({action:'fixture',actorUserId:1,sessionId,details:metadata});
      const cache=store.clockFor(1,1);
      await cache.putHttpCacheEntry({cacheKey:'stats',etag:'v1',payloadJson:metadata});
      assert.deepEqual((await cache.getHttpCacheEntry('stats')).payloadJson,expected);
      const input={sessionId,generation:lease.generation,actorUserId:1,opId:'push',
        idempotencyKey:'push-once',opType:'push'};
      const record=payload=>b.recordBrokerOperation({...input,payload});
      for(const payload of [{branch:canary},{target:{ref:'refs/heads/'+canary}},{accessToken:'opaque'}]){
        await assert.rejects(record(payload),{name:'ValidationError'});
        assert.deepEqual(await b.listPendingBrokerOperations(sessionId),[]);
      }
      const payload={branch:'feature/tokenCount-Fix',...harmless};
      assert.deepEqual((await record(payload)).payload,payload);
      assert.deepEqual((await b.listPendingBrokerOperations(sessionId))[0].payload,payload);
      assert.deepEqual((await b.assertGenerationAndRecordDispatch('push',sessionId,lease.generation)).payload,payload);
      const confirmed=await b.transitionBrokerOperation('push',['dispatched'],'confirmed',{result:metadata});
      assert.deepEqual(confirmed.result,expected);
      assert.equal(await s.readPublishOperation(canary),null);
      await s.finalizeCleanTurn(lease);
      assert.equal((await s.listAgentSessions(scope)).sessions[0].redactedTitle,'task [REDACTED]');
      assert.equal((await s.getAgentSessionEvents({...scope,sessionId,afterSeq:0}))[0].redactedText,'[REDACTED]');
      assert.deepEqual(await query('SELECT content FROM public.searchable_messages'),[{content:'[REDACTED]'}]);
    `);
    const audit = JSON.parse(db.admin("SELECT details FROM public.audit_log WHERE action='fixture'"));
    expect(audit).toMatchObject({ tokenCount: 11, passwordRequired: true });
    expect(JSON.stringify(audit)).not.toMatch(/opaque|ghp_/);
    expect(db.admin('SELECT count(*) FROM public.broker_operations')).toBe('1');
  });
});

it('C-02: journal, dispatch and Stop serialize; only admission charges a delivery', async () => {
  await withStorage(db => {
    const { run, start } = setup(db);
    start();
    run(`
      const {sessionId}=await s.createSession(create);
      const {generation}=await s.acquireGenerationLease(sessionId,1);
      const actorUserId=1,now=new Date().toISOString(),future='2100-01-01T00:00:00Z';
      const op={opId:'publish',sessionId,generation,actorUserId,status:'review_queued',targetBranch:'main',baseSha:'a'.repeat(40)};
      assert.deepEqual(await s.journalPublishOperation(op),await s.readPublishOperation('publish'));
      const journal=status=>s.journalPublishOperation({...op,status});
      await assert.rejects(journal('other'),{name:'ValidationError'});
      await assert.rejects(journal('dispatched'));
      const manifestId='b1d859b1-e1dc-4cfb-9b20-259ce02ddc79';
      const manifest={manifestId,sessionId,generation,actorUserId,githubHost:'github.com',
        githubRepoId:7,sourceRef:'refs/heads/work',targetRef:'refs/heads/main',baseSha:op.baseSha,
        headSha:'b'.repeat(40),mergeBaseSha:op.baseSha,bundleSha256:'c'.repeat(64),diffSha256:'d'.repeat(64),
        changedFilesManifestSha256:'e'.repeat(64),changedFiles:['index.ts'],policyVersion:'v1',
        reviewerPromptVersions:{codeReviewer:'code',securityReviewer:'security'},
        requestedModels:{codeReviewer:'a',securityReviewer:'b'},createdAt:now,expiresAt:future};
      await assert.rejects(s.saveReviewInputManifest({...manifest,changedFiles:['ghp_'+'x'.repeat(32)]}),{name:'ValidationError'});
      await s.saveReviewInputManifest(manifest);
      await assert.rejects(journal('review_passed'));
      const attestation={manifestId,role:'code-reviewer',promptVersion:'code',modelId:'a',verdict:'APPROVE',
        findings:[],completedAt:now};
      await assert.rejects(s.saveReviewerAttestation({...attestation,promptVersion:'wrong'}));
      await assert.rejects(s.saveReviewerAttestation({...attestation,modelId:'fallback'}));
      await s.saveReviewerAttestation(attestation);
      await assert.rejects(s.journalPublishOperation({...op,status:'review_passed',manifestId}));
      await s.saveReviewerAttestation({...attestation,role:'security-reviewer',promptVersion:'security',modelId:'b'});
      const other={...op,opId:'different',targetBranch:'other'};
      await s.journalPublishOperation(other);
      await assert.rejects(s.journalPublishOperation({...other,status:'review_passed',manifestId}));
      const blocked={...op,opId:'blocked'};
      await s.journalPublishOperation(blocked);
      await s.journalPublishOperation({...blocked,status:'review_blocked',manifestId});
      await assert.rejects(s.journalPublishOperation({...blocked,status:'approved'},2));
      await assert.rejects(s.journalPublishOperation({...blocked,status:'approved',overrideReason:' '},2));
      await s.journalPublishOperation({...blocked,status:'approved',overrideReason:'human override'},2);
      await s.journalPublishOperation({...op,status:'review_passed',manifestId});
      await assert.rejects(journal('approved'),{name:'ValidationError'});
      assert.equal((await s.journalPublishOperation({...op,status:'approved'},2)).actorUserId,1);
      await journal('dispatched');
      await assert.rejects(s.journalPublishOperation({...op,status:'approved'},2));
      for(const opId of ['sent','waiting'])await b.recordBrokerOperation({opId,sessionId,generation,
        actorUserId,opType:'push',idempotencyKey:opId,payload:{branch:'dev'}});
      await assert.rejects(b.transitionBrokerOperation('waiting',['prepared'],'dispatched'));
      await b.assertGenerationAndRecordDispatch('sent',sessionId,generation);
      const stop=await b.serializeStopAgainstDispatch(sessionId,1);
      assert.equal((await s.readPublishOperation('different')).status,'failed');
      assert.equal((await s.readPublishOperation('blocked')).status,'failed');
      assert.equal((await s.readPublishOperation(op.opId)).status,'uncertain');
      assert.equal((await journal('confirmed')).manifestId,manifestId);
      await assert.rejects(journal('failed'));
      assert.equal(await s.checkGenerationLease(sessionId,generation),false);
      assert.deepEqual(stop.revokedOpIds,['waiting']);assert.deepEqual(stop.uncertainOpIds,['sent']);
      await assert.rejects(b.assertGenerationAndRecordDispatch('waiting',sessionId,generation));
      assert.equal((await b.listPendingBrokerOperations(sessionId))[0].state,'uncertain');
      await b.transitionBrokerOperation('sent',['uncertain'],'confirmed');
      const watch=await c.upsertPrWatch({sessionId,actorUserId,githubRepoId:7,repoFullName:'org/repo',
        prNumber:1,mode:'autonomous_repair',maxCausalAutonomyBudget:1,nextPollAt:now});
      assert.deepEqual(await c.listDuePrWatches(now,10),[watch]);
      const {watchId}=watch;
      const observation=await c.recordPrObservation({sessionId,watchId,readinessState:'pending',headSha:'b'.repeat(40),
        summary:'waiting',observedAt:now});
      assert.equal(observation.watchId,watchId);
      const delivery={sessionId,watchId,actorUserId,deliveryKey:'one',kind:'autonomous_repair',payload:{},nextRetryAt:now};
      const queued=await c.enqueueDelivery(delivery);
      assert.deepEqual(await c.enqueueDelivery(delivery),queued);
      const [claim]=await c.claimDueDeliveries(now,10);
      assert.equal(claim.attempts,1);
      assert.deepEqual(await c.claimDueDeliveries(now,10),[]);
      await c.markDeliveryResult(queued.deliveryId,{attempt:claim.attempts,status:'failed',nextRetryAt:future});
      const [retry]=await c.claimDueDeliveries(future,10);
      assert.equal(retry.attempts,2);
      await assert.rejects(c.markDeliveryResult(queued.deliveryId,{attempt:1,status:'dead_letter'}));
      assert.equal((await c.readAutonomyBudget(sessionId)).consumed,0);
      const admit=(deliveryKey,attempt=2)=>s.admitAutonomousTurnWithBudget({sessionId,deliveryKey,actorUserId,
        maxCausalBudget:3,attempt});
      assert.equal((await admit('one',1)).admitted,false);
      const results=await Promise.all([admit('one'),admit('one')]);
      assert.equal(results.filter(r=>r.admitted&&r.lease).length,1);
      assert.equal(results.filter(r=>r.duplicate).length,1);
      await c.markDeliveryResult(queued.deliveryId,{attempt:2,status:'delivered'});
      assert.ok((await admit('one')).duplicate);
      const broader=await c.upsertPrWatch({...watch,prNumber:2,maxCausalAutonomyBudget:3});
      const second=await c.enqueueDelivery({...delivery,watchId:broader.watchId,deliveryKey:'two'});
      await c.claimDueDeliveries(now,10);
      await c.upsertPrWatch({...watch,maxCausalAutonomyBudget:3});
      assert.equal((await admit('two',1)).admitted,false);
      await s.finalizeCleanTurn(results.find(r=>r.admitted).lease);
      await c.upsertPrWatch(watch);
      assert.equal((await c.readAutonomyBudget(sessionId)).remaining,0);
      assert.equal((await admit('two',1)).admitted,false);
      await c.upsertPrWatch({...watch,maxCausalAutonomyBudget:3});
      await c.markDeliveryResult(second.deliveryId,{attempt:1,status:'dead_letter'});
      assert.equal((await admit('two',1)).admitted,false);
      assert.equal((await c.readAutonomyBudget(sessionId)).consumed,1);
      await c.scheduleWakeTimer({sessionId,actorUserId,runAt:now,reason:'wake'});
      assert.equal((await c.claimDueWakeTimers(now,1)).length,1);
      assert.equal((await c.claimDueWakeTimers(now,1)).length,0);
      const cache=store.clockFor(1,1);
      await cache.putHttpCacheEntry({cacheKey:'GET /repos?page=1 v1',etag:'e',payloadJson:{ok:true}});
      assert.equal((await cache.getHttpCacheEntry('GET /repos?page=1 v1')).etag,'e');
      assert.equal(await store.clockFor(2,1).getHttpCacheEntry('GET /repos?page=1 v1'),null);
      await assert.rejects(store.clockFor(1,0).getHttpCacheEntry('GET /repos?page=1 v1'));
    `);
    expect(db.admin(`SELECT count(*) FROM public.audit_log WHERE action='publish.approved'
      AND actor_user_id=2 AND details->>'turnActorUserId'='1'
      AND details->>'manifestId'='b1d859b1-e1dc-4cfb-9b20-259ce02ddc79'`)).toBe('2');
    expect(db.admin(`SELECT count(*) FROM public.audit_log WHERE target_id='blocked'
      AND details->>'overrideReason'='human override'`)).toBe('1');
    for (const finalize of [false, true]) run(`
      const {sessionId}=await s.createSession(create);
      const lease=await s.acquireGenerationLease(sessionId,1);
      const {generation}=lease;
      const finalize=${finalize};
      if(finalize) await s.appendSessionEvent({sessionId,lease,actorUserId:1,eventType:'assistant',
        text:'uncommitted',indexForSearch:true,sourceRepoIds:[7]});
      else await b.recordBrokerOperation({opId:'abort',sessionId,generation,actorUserId:1,
        opType:'push',idempotencyKey:'abort',payload:{}});
      const statement=finalize?'INSERT INTO public.searchable_messages':"SET state='dispatched'";
      const original=Client.prototype.query;
      let dispatch;
      let disconnected=false;
      Client.prototype.query=async function(sql,...args){
        if(typeof sql==='string'&&sql.includes(statement)) dispatch=this;
        if(sql==='COMMIT'&&this===dispatch){
          const [{pid}]=await query("SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted");
          assert.equal(this.processID,pid);
          this.connection.stream.destroy();
          await store.lost;
          disconnected=true;
          throw Error('disconnected');
        }
        return original.call(this,sql,...args);
      };
      await assert.rejects(finalize?s.finalizeCleanTurn(lease):b.assertGenerationAndRecordDispatch('abort',sessionId,generation));
      Client.prototype.query=original;
      assert.ok(disconnected);
      assert.equal(dispatch.connection.stream.destroyed,true);
      assert.deepEqual(await query("SELECT FROM public.searchable_messages WHERE content='uncommitted'"),[]);
      assert.deepEqual(await storage.readSessionLog(config,{sessionId,afterSeq:0,limit:5,allowedRepoIds:[7]}),[]);
      assert.equal((await query("SELECT state FROM public.broker_operations WHERE op_id='abort'"))[0].state,'prepared');
    `);
  });
});

it('C-02 recovery_mode: reconcile pending work before exit without admitting new writes', async () => {
  await withStorage(db => {
    const { run, start, prelude } = setup(db);
    start();
    run(`
      const {sessionId}=await s.createSession(create);
      const {generation}=await s.bumpGenerationLease(sessionId,1);
      assert.equal(await s.checkGenerationLease(sessionId,generation),true);
      await b.recordBrokerOperation({opId:'push',sessionId,generation,actorUserId:1,
        opType:'push',idempotencyKey:'push',payload:{}});
      await b.assertGenerationAndRecordDispatch('push',sessionId,generation);
      await b.serializeStopAgainstDispatch(sessionId,1);
    `);
    db.admin('UPDATE public.system_state SET recovery_mode=true');
    run(`
      const [{sessionId}]=await s.listSessions();
      assert.deepEqual(await s.readSessionEvents(sessionId,0,10,{mode:'all_human_shared'}),[]);
      await assert.rejects(s.acquireGenerationLease(sessionId,1));
      await assert.rejects(c.listDuePrWatches(new Date().toISOString(),1));
      await assert.rejects(exit(s),{name:'RecoveryModeBlockedError'});
    `);
    db.run('daemon', prelude + `
      const store=await open({verifyReconciliation:async()=>{
        const [op]=await store.broker.listPendingBrokerOperations();
        assert.equal(op.state,'uncertain');
        await store.broker.transitionBrokerOperation(op.opId,['uncertain'],'confirmed');
        return true;
      }});
      try { assert.equal((await exit(store.sessions)).recoveryMode,false) }
      finally { await store.close();await peer.end() }
    `);
    expect(db.admin("SELECT count(*) FROM public.audit_log WHERE action='broker.confirmed'")).toBe('1');
  });
});

it('A-05/A-09 recovery_mode: Stop bypasses row contention; killing only the holder rolls back before takeover', async () => {
  await withStorage(db => {
    const { run, start } = setup(db);
    start();
    run(`
      const {sessionId}=await s.createSession(create);
      const lease=await s.acquireGenerationLease(sessionId,1);
      const context=l=>({sessionId,expectedGeneration:l.generation,instanceEpoch:l.instanceEpoch,actorUserId:1,source:'agent_sdk'});
      const save=l=>candidates.saveCandidate({...context(l),githubRepoId:7,title:'Title',content:'body'});
      await s.taintTurn(lease);
      const {memoryId}=await save(lease);
      await peer.query('BEGIN; SELECT FROM public.memories FOR UPDATE');
      const edit=()=>candidates.updateCandidate({...context(lease),memoryId,allowedRepoIds:[7],content:'edit'});
      const timeout=assert.rejects(edit(),/55P03/);
      const waitForLock=async()=>{
        const until=performance.now()+800;
        while(!(await query("SELECT FROM pg_locks WHERE NOT granted AND locktype='transactionid'")).length)
          assert.ok(performance.now()<until,'contention not observed');
      };
      await waitForLock();
      await b.serializeStopAgainstDispatch(sessionId,1);
      assert.equal((await query("SELECT count(*)::int n FROM pg_locks WHERE NOT granted AND locktype='transactionid'"))[0].n,1);
      await timeout;await peer.query('ROLLBACK');
      const active=await s.acquireGenerationLease(sessionId,1);
      await s.taintTurn(active);
      const original=Client.prototype.query;
      let signal;
      const paused=new Promise(resolve=>signal=resolve);
      let resume;
      const gate=new Promise(resolve=>resume=resolve);
      Client.prototype.query=async function(sql,...args){
        const result=await original.call(this,sql,...args);
        if(typeof sql==='string'&&sql.includes('INSERT INTO public.audit_log')&&args[0]?.[1]==='candidate.save'){
          signal(this);await gate;
        }
        return result;
      };
      const write=assert.rejects(save(active));
      const holder=await paused;
      const queued=assert.rejects(save(active));
      holder.connection.stream.destroy();
      await Promise.race([store.lost,new Promise((_,reject)=>setTimeout(()=>reject(Error('no loss signal')),1500).unref())]);
      resume();await Promise.all([write,queued]);Client.prototype.query=original;
      await assert.rejects(s.acquireGenerationLease(sessionId,1));
      assert.equal((await query('SELECT memory_id FROM public.memories')).length,1);
      assert.equal((await query('SELECT revision_id FROM public.memory_revisions')).length,1);
      assert.ok((await query('SELECT tainted FROM public.session_turns ORDER BY generation DESC LIMIT 1'))[0].tainted);
    `);
    expect(db.admin("SELECT count(*) FROM public.audit_log WHERE action='candidate.save'")).toBe('1');
    run(`
      const [{sessionId,currentGeneration}]=await s.listSessions();
      const {instanceEpoch,recoveryMode}=await s.getRecoveryModeState();
      assert.equal(recoveryMode,false);
      await assert.rejects(candidates.saveCandidate({sessionId,actorUserId:1,source:'agent_sdk',githubRepoId:7,
        expectedGeneration:currentGeneration,instanceEpoch:instanceEpoch-1,title:'old',content:'old'}));
      assert.equal((await query('SELECT memory_id FROM public.memories')).length,1);
    `);
  });
});
