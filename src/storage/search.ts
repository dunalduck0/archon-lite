import {
  EmbeddingValidationError, parseGithubUserId, PublishConflictError, ValidationError,
  type EmbeddingCorpus, type EmbeddingCoverageStats, type LexicalSearchHit, type MemoryRecord,
  type MemoryRevisionRecord, type MemoryWriteAuthorization, type PendingEmbeddingRow,
  type SearchMemoryStorePort, type SearchQueryFilter, type VectorQueryFilter, type VectorSearchHit,
} from '../shared/index.js';
import { clean, limit, one, rows, scopeIds, type Database } from './database.js';

const fields = `memory_id,github_repo_id,session_id,title,content,status,revision,approval_digest,
  created_by_user_id,approved_by_user_id,embedding_profile,embedding_actor_user_id,embedding_state,created_at,updated_at`;

function human(auth: MemoryWriteAuthorization, actor: number | null) {
  // Agent writes require the generation/instance arguments of the Toolbox functions.
  if (auth.source !== 'human_ui' || auth.actorUserId !== actor) throw new ValidationError('Invalid human provenance');
  return parseGithubUserId(actor);
}

function vector(input: readonly number[]) {
  if (input.length !== 1024 || !Array.isArray(input)) throw new EmbeddingValidationError('Expected 1024 dimensions');
  let norm = 0;
  for (const value of input) {
    if (!Number.isFinite(value)) throw new EmbeddingValidationError('Non-finite embedding value');
    norm += Math.fround(value) ** 2;
  }
  if (!Number.isFinite(norm) || norm === 0) throw new EmbeddingValidationError('Invalid embedding norm');
  return JSON.stringify(input);
}

function corpusInfo(corpus: EmbeddingCorpus) {
  if (corpus === 'memories') return { table: 'memories', id: 'memory_id', content: "title||E'\\n'||content" };
  if (corpus === 'searchable_messages') return { table: 'searchable_messages', id: 'id', content: 'content' };
  throw new ValidationError('Unknown embedding corpus');
}

function search(db: Database, corpus: EmbeddingCorpus, filter: SearchQueryFilter): Promise<LexicalSearchHit[]>;
function search(db: Database, corpus: EmbeddingCorpus, filter: VectorQueryFilter): Promise<VectorSearchHit[]>;
function search(db: Database, corpus: EmbeddingCorpus, filter: VectorQueryFilter | SearchQueryFilter) {
  const memory = corpus === 'memories';
  const semantic = 'queryVector' in filter;
  const allowed = scopeIds(filter.repoAccessScope);
  const { table, id } = corpusInfo(corpus);
  const repo = memory ? 'm.github_repo_id' : 's.github_repo_id';
  const actor = memory ? 's' : 'm';
  const status = memory ? 'm.status' : 's.status';
  const content = memory ? "m.title||' '||m.content" : 'm.content';
  const visibility = memory
    ? `(m.status='approved' OR ($2::boolean AND $1::bigint[] IS NULL AND m.status='candidate'))`
    : `($2::boolean=false AND ($1::bigint[] IS NULL OR (cardinality(m.source_repo_ids)>0 AND m.source_repo_ids <@ $1)))`;
  const rank = semantic ? '1-(m.embedding <=> $10::vector) AS cosine_similarity' :
    `ts_rank_cd(m.search_tsv,websearch_to_tsquery('english',$10))+
      (strpos(lower(${content}),lower($10))>0)::int+similarity(${content},$10) AS score`;
  const matches = semantic ? `m.embedding_state='embedded' AND m.embedding_profile=$11 AND $11=$12` :
    `(m.search_tsv @@ websearch_to_tsquery('english',$10) OR strpos(lower(${content}),lower($10))>0
      OR (${content}) % $10)`;
  const args = [allowed, memory && !!filter.includeCandidates, filter.sessionId, filter.actor || null,
    filter.repo || null, filter.status || null, filter.since, filter.until, limit(filter.limit),
    ...(semantic ? [vector(filter.queryVector), filter.activeEmbeddingProfile, db.profile] : [clean(filter.queryText)])];
  return db.read(c => rows<LexicalSearchHit | VectorSearchHit>(c, `SELECT '${corpus}' AS corpus,m.${id} AS id,
    m.session_id,${repo} AS github_repo_id,left(${content},512) AS snippet,${rank}${memory ? ',m.status' : ''}
    FROM ${table} m LEFT JOIN sessions s USING(session_id)
    WHERE ${visibility} AND ($1::bigint[] IS NULL OR (cardinality($1)>0 AND (${repo} IS NULL OR ${repo}=ANY($1))))
      AND ($3::uuid IS NULL OR m.session_id=$3)
      AND ($4::text IS NULL OR lower($4) IN (lower(${actor}.github_login),lower(${actor}.display_name)))
      AND ($5::text IS NULL OR lower($5) IN (lower(s.repo_full_name),lower(split_part(s.repo_full_name,'/',2))))
      AND ($6::text IS NULL OR ${status}=$6) AND ($7::timestamptz IS NULL OR m.created_at>=$7)
      AND ($8::timestamptz IS NULL OR m.created_at<=$8) AND ${matches}
    ORDER BY ${semantic ? 'cosine_similarity' : 'score'} DESC,m.created_at DESC,id LIMIT $9`, args));
}

export function searchStore(db: Database): Omit<SearchMemoryStorePort, 'appendAuditLog'> {
  return {
    searchMemoriesLexical: filter => search(db, 'memories', filter),
    searchSearchableMessagesLexical: filter => search(db, 'searchable_messages', filter),
    searchMemoriesVector: filter => search(db, 'memories', filter),
    searchSearchableMessagesVector: filter => search(db, 'searchable_messages', filter),
    createMemory: input => db.write(c => one<MemoryRecord>(c, `INSERT INTO memories
      (session_id,github_repo_id,title,content,created_by_user_id,modified_by_user_id,write_source)
      VALUES($1,$2,$3,$4,$5,$5,'human_ui') RETURNING ${fields}`,
    [input.sessionId, input.githubRepoId, clean(input.title), clean(input.content), human(input.writeAuthorization, input.actorUserId)])),
    getMemory: id => db.read(async c =>
      (await rows<MemoryRecord>(c, `SELECT ${fields} FROM memories WHERE memory_id=$1`, [id]))[0] ?? null),
    editMemory: input => db.write(c => one<MemoryRecord>(c, `UPDATE memories SET title=coalesce($2,title),content=$3,
      status='candidate',approved_by_user_id=NULL,modified_by_user_id=$4,reason=$5,write_source='human_ui'
      WHERE memory_id=$1 AND status IN ('candidate','approved') RETURNING ${fields}`,
    [input.memoryId, input.title === undefined ? null : clean(input.title), clean(input.content),
      human(input.writeAuthorization, input.actorUserId), input.reason && clean(input.reason)])),
    listMemoryRevisions: id => db.read(c => rows<MemoryRevisionRecord>(c, `SELECT revision_id,memory_id,version,
      content,status,actor_user_id,reason,created_at FROM memory_revisions WHERE memory_id=$1 ORDER BY version`, [id])),
    approveMemory: (id, actor, digest) => db.write(async c => {
      const [approved] = await rows<MemoryRecord>(c, `UPDATE memories SET status='approved',approved_by_user_id=$2,
        modified_by_user_id=$2,write_source='human_ui',reason=NULL
        WHERE memory_id=$1 AND status='candidate' AND approval_digest=$3 RETURNING ${fields}`,
      [id, parseGithubUserId(actor), digest]);
      if (!approved) throw new PublishConflictError('Approval no longer matches candidate revision');
      return approved;
    }),
    archiveMemory: (id, actor) => db.write(c => one<MemoryRecord>(c, `UPDATE memories SET status='archived',
      modified_by_user_id=$2,write_source='human_ui',reason=NULL
      WHERE memory_id=$1 AND status IN ('candidate','approved') RETURNING ${fields}`, [id, parseGithubUserId(actor)])),
    remediateSecretMemory: (id, actor, text, reason) => db.write(c => one<MemoryRecord>(c, `UPDATE memories SET
      status='remediated',title='[REDACTED]',content=$3,modified_by_user_id=$2,write_source='human_ui',reason=$4
      WHERE memory_id=$1 AND status<>'remediated' RETURNING ${fields}`, [id, parseGithubUserId(actor), clean(text), clean(reason)])),
    claimPendingEmbeddingRows: (profile, count) => db.write(async c => {
      if (profile !== db.profile) throw new EmbeddingValidationError('Inactive embedding profile');
      const claimed: PendingEmbeddingRow[] = [];
      const max = Math.min(64, limit(count));
      for (const corpus of ['memories', 'searchable_messages'] as const) {
        const { table, id, content } = corpusInfo(corpus);
        const repo = corpus === 'memories' ? 'github_repo_id' :
          '(SELECT github_repo_id FROM sessions s WHERE s.session_id=m.session_id)';
        claimed.push(...await rows<PendingEmbeddingRow>(c, `UPDATE ${table} m SET claimed_until=now()+interval '1 minute'
          WHERE ${id} IN (SELECT ${id} FROM ${table} WHERE embedding_state='pending' AND embedding_profile=$1
            AND (claimed_until IS NULL OR claimed_until<=now()) ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED)
          RETURNING '${corpus}' AS corpus,${id} AS id,${repo} AS github_repo_id,${content} AS content,
            content_hash,embedding_actor_user_id,embedding_profile`, [profile, max - claimed.length]));
      }
      return claimed;
    }),
    storeEmbeddingVector: input => db.write(async c => {
      const { table, id } = corpusInfo(input.corpus);
      const embedding = vector(input.vector);
      if (input.embeddingProfile !== db.profile) return false;
      const result = await c.query(`UPDATE ${table} SET embedding=$4::vector,embedding_state='embedded',claimed_until=NULL
        WHERE ${id}=$1 AND content_hash=$2 AND embedding_profile=$3 AND embedding_state='pending'`,
      [input.id, input.expectedContentHash, input.embeddingProfile, embedding]);
      return result.rowCount === 1;
    }),
    markEmbeddingState: input => db.write(async c => {
      const { table, id } = corpusInfo(input.corpus);
      if (input.embeddingProfile !== undefined && input.embeddingProfile !== db.profile) return false;
      const result = await c.query(`UPDATE ${table} SET embedding_state=$4,claimed_until=NULL,
          embedding=CASE WHEN $4='embedded' THEN embedding END
        WHERE ${id}=$1 AND content_hash=$2 AND embedding_profile=$3`,
      [input.id, input.expectedContentHash, db.profile, input.state]);
      return result.rowCount === 1;
    }),
    getEmbeddingCoverageStats: profile => db.read(c => one<EmbeddingCoverageStats>(c, `SELECT $1::text AS active_profile,
      count(*) FILTER(WHERE embedding_state<>'skipped_unattributed') AS eligible_total,
      count(*) FILTER(WHERE embedding_state='embedded' AND embedding_profile=$1) AS embedded_count,
      count(*) FILTER(WHERE embedding_state='pending' OR (embedding_state='embedded' AND embedding_profile<>$1)) AS pending_count,
      count(*) FILTER(WHERE embedding_state='failed') AS failed_count,
      count(*) FILTER(WHERE embedding_state='skipped_unattributed') AS skipped_unattributed_count
      FROM (SELECT embedding_state,embedding_profile FROM memories UNION ALL
        SELECT embedding_state,embedding_profile FROM searchable_messages) AS corpus`, [profile])),
  };
}
