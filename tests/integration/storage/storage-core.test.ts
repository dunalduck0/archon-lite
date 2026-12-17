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
      INSERT INTO public.session_events(session_id,seq,generation,event_type,redacted_text,source_repo_ids,metadata)
      VALUES ('${session}',1,1,'message','safe','{7}','{"private":true}'),
             ('${session}',2,1,'message','excluded','{7,8}','{}'),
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
    expect(JSON.parse(read(7, 10))).toEqual([
      { seq: 1, eventType: 'message', redactedText: 'safe' },
      { seq: 3, eventType: 'message', redactedText: '[oversized]' },
    ]);
    expect(read(8, 10)).toBe('[]');
    expect(() => read(7, 101)).toThrow(/ValidationError/);
  });
});
