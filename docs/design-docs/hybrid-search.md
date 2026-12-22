# Hybrid search: future design and recommendation

**2026-12-21 | Future work. Not part of the current design.**

The current design searches Sessions and Memory with PostgreSQL full-text search ([design.md L192](https://github.com/dunalduck0/archon-lite/blob/494d1acde0a5823d6c898fe47f7259ed92325bea/docs/design-docs/design.md#L192), in [#76](https://github.com/dunalduck0/archon-lite/pull/76)). Embeddings were removed from it to keep the first release simple. This document records what we decided and found, so we can add hybrid search later without redoing the research.

Labels used below:
- **Demonstrated:** a project's own code, documentation or release shows it, with a link pinned to a commit. Nothing here was installed, built or benchmarked for Archon-Lite.
- **[Untested proposal]:** our design. It has not been built or measured.

## 1. Why

Agents need to find earlier work by meaning, not only by shared words. The user's example:

> "if I've worked on redact logging. later on, I need to work on redact session data. I wanted to recall what I did for redact logging and leverage the work for redact session. continue could mean agent retrieves the relevant sessions and summarize the method and delivery and reasoning how much can be leverage into today's new task. the agent should have full access to the entire session and the agent has to decide which part to use."

Full-text search finds "redact logging" when the words match. It misses a session that said "scrub secrets from log lines", and it does not weight rare terms such as `redactSecrets` above common ones. Hybrid search fixes both: a lexical leg for exact words and identifiers, a vector leg for meaning, and one ranked list.

## 2. Decisions already made

| Decision | Source |
|---|---|
| Retrieval is hybrid. Structured filters and text search run in the same query, not as separate tools. | The user: "all state-of-the-art search are hybrid". |
| The lexical leg ranks with BM25. | The user: "BM25 for sure improves search". |
| BM25 comes from [`pg_textsearch`](https://github.com/timescale/pg_textsearch), added later. | The user, approving #76: "Let's bump up Postgresql to 17 in case future to add pg_textsearch". |
| PostgreSQL 17. | Same quote. `pg_textsearch` needs 17 or later. |
| Embeddings come from the Copilot embedding service with the member's own GitHub token, as Archon calls it. | The user: "it's decided to use embedding comes with copilot sdk. with archon source code, it hard-coded the endpoint and uses github auth". |
| Build on PostgreSQL. Do not adopt a memory framework such as mem0. | Recommendation accepted in the design discussion; reasons in §7. |

## 3. Recommendation

**pgvector for vectors, `pg_textsearch` for BM25, fused with Reciprocal Rank Fusion (RRF) in one SQL query, on PostgreSQL 17 [Untested proposal].** It keeps one database, adds two permissively licensed extensions, and changes no tables Lite already owns except to add columns and indexes.

This is a published pattern:
- **Demonstrated:** Timescale's cookbook builds a `bm25` index with `pg_textsearch` and a vector index, then fuses the two rankings with `1.0/(60+rank)` in one query ([cookbook L570-610](https://github.com/timescale/cookbook-search/blob/fa31e174318d753bf5079d9755c017c09d7d9656/Hybrid-search/README.md#L570-L610)). Tiger Data's post [Yes, You Can Do Hybrid Search in Postgres](https://www.tigerdata.com/blog/hybrid-search-postgres-you-probably-should) walks through the same query.
- **Demonstrated:** `pg_textsearch` does BM25 only, with no vectors ([README](https://github.com/timescale/pg_textsearch/blob/1ff4a442ad4a0a797fd1045d04abe837b43e0334/README.md)). The cookbook pairs it with pgvectorscale, which installs pgvector ([L160-167](https://github.com/timescale/cookbook-search/blob/fa31e174318d753bf5079d9755c017c09d7d9656/Hybrid-search/README.md#L160-L167)). Plain pgvector is enough at Lite's size.

Add it in phases (§6), each gated by the evaluation (§8).

## 4. Design [Untested proposal]

### 4.1 Shape

```mermaid
flowchart LR
  Q[text + filters] --> F[Filters<br/>repository, author, status,<br/>kind, dates]
  F --> LX[Lexical leg<br/>BM25 via pg_textsearch<br/>top 50]
  F --> VX[Vector leg<br/>pgvector cosine distance<br/>top 50]
  QE[Embed query text<br/>as the acting member] --> VX
  LX --> J[FULL OUTER JOIN on id]
  VX --> J
  J --> RRF[Weighted RRF, k = 60<br/>then ranking prior]
  RRF --> OUT[Top N with source,<br/>author, date and both ranks]
```

- **Filters run inside both legs, before each `LIMIT`.** A filtered row cannot be crowded out by unfiltered ones.
- **A full outer join keeps one-leg hits.** An exact identifier found only by BM25 still appears. mem0's open-source search drops these: it takes candidates only from semantic results ([memory/index.ts L1565-1572](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0-ts/src/oss/src/memory/index.ts#L1565-L1572)).
- **RRF uses ranks, not raw scores.** BM25 scores and cosine distances are not comparable; ranks are. Either leg's scorer can change without touching fusion.
- **Exact vector scan first.** Ten members produce perhaps 10⁵-10⁶ rows. Add an HNSW index only when measured latency needs it. With selective filters, HNSW can return too few rows unless iterative scans are on ([pgvector filtering](https://github.com/pgvector/pgvector#filtering)).
- **Recall never depends on vectors.** If the query cannot be embedded, or a row has no vector, the lexical leg and the filters still answer, and the result says it is lexical-only. Archon degrades the same way (§4.4).

### 4.2 Agent tools

The current design lists Search ("by text") and Query ("by structured filters") as separate operations for Sessions and Memory ([design.md L84-87](https://github.com/dunalduck0/archon-lite/blob/494d1acde0a5823d6c898fe47f7259ed92325bea/docs/design-docs/design.md#L84-L87)). Hybrid search serves both with one call:

| Parameter | Meaning |
|---|---|
| `text` | Optional. Empty text gives a filtered list ordered by date: today's Query. |
| `corpora` | Sessions (turns), memory entries, or both. |
| `filters` | Repository, author, session, status, kind, date range. |
| `limit` | Default 10, within the existing result-size bounds. |

Each hit returns its type and id, a snippet, author, date, source session and turn range, repository, and `lexical_rank`, `vector_rank` and fused score. The agent then reads whatever it needs with the existing Read operation, up to the full transcript. Results are untrusted material, as design.md requires ([L163](https://github.com/dunalduck0/archon-lite/blob/494d1acde0a5823d6c898fe47f7259ed92325bea/docs/design-docs/design.md#L163)).

Whether to rename the tools or keep Search and Query as two entry points over the same query is a wording choice for that release.

### 4.3 Query sketch

One statement per corpus; results from several corpora are merged by fused score.

```sql
-- [Untested proposal] turns corpus; memory entries use the same shape.
WITH scope AS (
  SELECT t.* FROM session_turns t
  WHERE ($repo   IS NULL OR t.repo   = $repo)
    AND ($author IS NULL OR t.author = $author)
    AND ($since  IS NULL OR t.created_at >= $since)
    AND ($until  IS NULL OR t.created_at <  $until)
),
lex AS (   -- BM25 via pg_textsearch; scores are negative, so ascending order
  SELECT id, row_number() OVER (ORDER BY search_text <@> to_bm25query($text, 'session_turns_bm25')) AS r
  FROM scope
  WHERE $text <> ''
  ORDER BY search_text <@> to_bm25query($text, 'session_turns_bm25')
  LIMIT 50
),
vec AS (
  SELECT id, row_number() OVER (ORDER BY embedding <=> $qvec) AS r
  FROM scope
  WHERE $qvec IS NOT NULL AND embedding IS NOT NULL
  ORDER BY embedding <=> $qvec
  LIMIT 50
)
SELECT s.id, l.r AS lexical_rank, v.r AS vector_rank,
       COALESCE($w_lex / (60.0 + l.r), 0) + COALESCE($w_vec / (60.0 + v.r), 0) AS score
FROM lex l FULL OUTER JOIN vec v USING (id)
JOIN scope s USING (id)
ORDER BY score DESC
LIMIT $limit;
-- Empty text and no query vector: ORDER BY created_at DESC over scope.
```

Before `pg_textsearch` is installed, the `lex` CTE uses built-in ranking. Nothing else changes:

```sql
lex AS (
  SELECT id, row_number() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS r
  FROM scope, websearch_to_tsquery('simple', $text) q
  WHERE $text <> '' AND tsv @@ q
  ORDER BY ts_rank_cd(tsv, q) DESC
  LIMIT 50
)
```

`ts_rank_cd` is not BM25: it scores each row on its own, with no inverse document frequency ([PostgreSQL ranking](https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-RANKING)).

**Demonstrated `pg_textsearch` behaviour that affects this query:**
- Query form `ORDER BY col <@> to_bm25query(...) LIMIT k`; the index is `USING bm25(col) WITH (text_config='simple')` ([README L260-292](https://github.com/timescale/pg_textsearch/blob/1ff4a442ad4a0a797fd1045d04abe837b43e0334/README.md#L260-L292)).
- Other `WHERE` conditions are post-filters; results stay correct and the scan goes deeper until `LIMIT` is filled ([L237-253](https://github.com/timescale/pg_textsearch/blob/1ff4a442ad4a0a797fd1045d04abe837b43e0334/README.md#L237-L253)). Latency with selective filters is unmeasured.
- No phrase queries ([cookbook L664](https://github.com/timescale/cookbook-search/blob/fa31e174318d753bf5079d9755c017c09d7d9656/Hybrid-search/README.md#L664)). One column per index, so index a generated `search_text` column.

### 4.4 Embeddings

**Demonstrated, in Archon** at [`2ec4cc7`](https://github.com/health-futures/archon/tree/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c). Lite imports no Archon code (INV-2); this describes the wire contract only.
- Hard-coded constants ([embedding-index.ts L699-704](https://github.com/health-futures/archon/blob/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c/server/src/memory/embedding-index.ts#L699-L704)): `POST https://api.github.com/embeddings`, model `metis-1024-I16-Binary`, 1024 dimensions, batches of 64, 15-second timeout.
- A plain `fetch` with `Authorization: Bearer <GitHub token>` and `X-GitHub-Api-Version: 2025-05-01`; body `{inputs, model}`; response `{embeddings: [{embedding}]}` ([L739-781](https://github.com/health-futures/archon/blob/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c/server/src/memory/embedding-index.ts#L739-L781)).
- A 401 quarantines that token ([L766-768](https://github.com/health-futures/archon/blob/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c/server/src/memory/embedding-index.ts#L766-L768)). With no token, search falls back to lexical-only results ([L246](https://github.com/health-futures/archon/blob/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c/server/src/memory/embedding-index.ts#L246)).
- The token comes from the acting user, never another user's ([copilot-embeddings-auth.ts](https://github.com/health-futures/archon/blob/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c/server/src/services/copilot-embeddings-auth.ts)).
- The Copilot SDK itself exposes no embedding method. "The embedding that comes with the Copilot SDK" means this REST service, called with a token Copilot accepts.

**For Lite [Untested proposal]:**
- **Embed as the row's member.** A turn is embedded with its author's token; a memory entry with its author's (or approver's, if approval is added). This follows INV-3, "Use only that author's GitHub credentials" ([design.md L151](https://github.com/dunalduck0/archon-lite/blob/494d1acde0a5823d6c898fe47f7259ed92325bea/docs/design-docs/design.md#L151)). Never borrow another member's token.
- **Embed the query as the member whose run calls search.** If that fails, return lexical-only results and say so.
- **Rows with no member** (for example system-written text) get no vector. The lexical leg still finds them.
- **Store the attribution.** Each vector records its profile (`copilot:metis-1024-I16-Binary:1024`) and the member who paid for it. A CHECK refuses a vector without both. Never mix profiles in one column; changing provider means re-embedding under a new profile.
- **Embed only redacted text.** INV-8 redacts on entry, so embedding the stored text is safe. The text still leaves the server for GitHub's endpoint; the operator should accept that.
- **Back off on 403 and 429.** GitHub uses 403 for rate limits, so neither is an auth failure.

### 4.5 Schema sketch

```sql
-- [Untested proposal] PostgreSQL 17
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_textsearch;   -- phase 2; needs shared_preload_libraries

ALTER TABLE session_turns          -- and the memory entries table, with the same columns
  ADD COLUMN search_text text,     -- context line (session title, repository) + turn text
  ADD COLUMN tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
  ADD COLUMN embedding vector(1024),
  ADD COLUMN embedding_profile text,
  ADD COLUMN embedding_member_id bigint,
  ADD COLUMN embedding_state text NOT NULL DEFAULT 'pending'
    CHECK (embedding_state IN ('pending', 'embedded', 'skipped_unattributed', 'failed')),
  ADD CHECK ((embedding_state = 'embedded') = (embedding IS NOT NULL)),
  ADD CHECK (embedding IS NULL OR (embedding_profile IS NOT NULL AND embedding_member_id IS NOT NULL));

CREATE INDEX session_turns_tsv  ON session_turns USING gin (tsv);   -- phase 1 fallback
CREATE INDEX session_turns_bm25 ON session_turns
  USING bm25 (search_text) WITH (text_config = 'simple');          -- phase 2
```

Table and column names are placeholders; use whatever the implemented schema calls them. Index turns rather than single events, so one hit is one exchange. Prepending a context line before indexing follows Anthropic's [contextual retrieval](https://www.anthropic.com/news/contextual-retrieval).

### 4.6 Ranking prior

After RRF, multiply by a small prior: lower for superseded or archived memory entries, neutral for turns. Start at 1.0 for everything and change only when the evaluation shows a need.

## 5. Reuse scenario [Untested proposal]

```mermaid
sequenceDiagram
  participant U as Member
  participant A as Agent
  participant S as Search
  participant R as Read
  participant G as Repository
  U->>A: Redact session data. Reuse what we did for redact logging.
  A->>S: search("redact logging secrets", corpora = sessions + memory)
  S-->>A: Ranked turns and entries, with session, author and date
  A->>R: Read the cited turns, then more of the best session as needed
  A->>G: Check the cited files and PRs still exist on today's branch
  A-->>U: Reuse brief: method, deliverables, reasoning, what transfers, what differs, risks
  U->>A: Proceed
```

The reuse brief has six parts: prior work (sessions, dates, authors, outcomes), method, deliverables (confirmed on today's branch), reasoning, a transfer estimate (applies directly, needs adapting, does not apply), and risks. The agent decides how much of each session to read. Checking citations against the current branch follows GitHub Copilot Memory's practice of verifying a memory before using it.

## 6. Phases

Each phase changes only the ranking inside the query. Tools, filters and result shape stay the same. Move to the next phase only when the evaluation (§8) shows it helps.

| Phase | Adds | Cost |
|---|---|---|
| **0. Today** | Full-text search with `tsvector`, GIN and `ts_rank_cd`; structured filters. | None beyond the current design. |
| **1. Shared query shape** | Search and Query use the §4.3 query with only the lexical leg. Record queries and results for evaluation. | A refactor, no new dependency. |
| **2. BM25** | `pg_textsearch` and a `bm25` index; swap only the `lex` CTE. | PostgreSQL 17 (decided); `shared_preload_libraries` and a restart; a pinned image with the extension. |
| **3. Vectors** | pgvector, the embedding columns, a background embedding worker, the `vec` CTE and RRF. | Calls to GitHub's endpoint; per-member tokens; backfill. |
| **4. Optional reranker** | Rerank the top 30 with a cross-encoder or an LLM. | Latency and cost; only if the evaluation shows a gain. |

Phase 3 could come before phase 2. BM25 was decided first, so it is listed first.

## 7. Alternatives considered

| Option | What is demonstrated | Verdict |
|---|---|---|
| **Built-in `ts_rank_cd` only** | Ships with PostgreSQL; no IDF ([docs](https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-RANKING)). | Today's search and the phase 1 fallback. Not BM25. |
| **ParadeDB `pg_search`** | BM25, vectors and filters in one index, with a documented single-query RRF ([rrf.mdx L32-66](https://github.com/paradedb/paradedb/blob/1406be673a80ba285a2f619d3f8436766ccf0c2c/docs/reference/hybrid/rrf.mdx#L32-L66); [ParadeDB blog](https://www.paradedb.com/blog/hybrid-search-in-postgresql-the-missing-manual)). AGPL-3.0 ([README L118-122](https://github.com/paradedb/paradedb/blob/1406be673a80ba285a2f619d3f8436766ccf0c2c/README.md#L118-L122)). Prebuilt packages for Linux and macOS, none for Windows ([install](https://github.com/paradedb/paradedb/blob/1406be673a80ba285a2f619d3f8436766ccf0c2c/docs/operate/deploy/self-hosted/extension.mdx#L13-L19)). Its vector index "works best on mostly static datasets" ([vector.mdx L7-11](https://github.com/paradedb/paradedb/blob/1406be673a80ba285a2f619d3f8436766ccf0c2c/docs/reference/indexing/field-types/vector.mdx#L7-L11)). | Not chosen. Lite writes every turn, and ParadeDB is the most complex option. AGPL needs no source release for an unmodified install used over SQL, but some organizations ban AGPL outright (for example [Google](https://opensource.google/documentation/reference/using/agpl-policy)). Not legal advice. |
| **VectorChord-bm25** | BM25 only; AGPLv3 or Elastic License v2; needs the separate `pg_tokenizer`; only English tested ([README L439](https://github.com/supervc-stack/VectorChord-bm25/blob/14fc2a332b665e1f38eb5d59bb85c8ac1a00490d/README.md#L439), [L468-476](https://github.com/supervc-stack/VectorChord-bm25/blob/14fc2a332b665e1f38eb5d59bb85c8ac1a00490d/README.md#L468-L476)). | Not chosen. `pg_textsearch` is permissive and simpler. |
| **mem0 (TypeScript)** | Apache-2.0. Creates its own database and `memories` table ([pgvector.ts L235-321](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0-ts/src/oss/src/vector_stores/pgvector.ts#L235-L321)); keeps history in SQLite ([defaults.ts L29-32](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0-ts/src/oss/src/config/defaults.ts#L29-L32)); no Copilot embedder ([factory.ts L76-103](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0-ts/src/oss/src/utils/factory.ts#L76-L103)); telemetry on by default ([telemetry.ts L14-20](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0-ts/src/oss/src/utils/telemetry.ts#L14-L20)); drops lexical-only hits (§4.1). | Do not adopt. It would add a second store and bypass Lite's attribution. Borrow its ADD / UPDATE / DELETE / NOOP consolidation idea if Lite later writes memory in the background. |
| **Letta, Zep / Graphiti, LangMem, Cognee** | Letta is an agent harness ([letta-code README L5](https://github.com/letta-ai/letta-code/blob/6737777497907cb445db2aec0f0ba1da069e9239/README.md#L5)). Graphiti is Python and needs a graph database ([README L164-167](https://github.com/getzep/graphiti/blob/2019b9229f3a7a32ffe1d760da53235dc66ad4f4/README.md#L164-L167)). LangMem is Python on LangGraph ([README L16-21](https://github.com/langchain-ai/langmem/blob/fe6d15e70d8bb0747683be4ac251f7841d8fafad/README.md#L16-L21)). Cognee's PostgreSQL graph store is a demo ([README L276-278](https://github.com/topoteretes/cognee/blob/b5036bdf3873f182bfbb19baadd50cc7b30c78c8/README.md#L276-L278)). None ships a Copilot embedder. | Do not adopt. Each adds a service, a language or a second store. Borrow ideas only: superseding instead of deleting (Zep), background consolidation (Letta, LangMem). |

## 8. Evaluation

Build a test set of 40-60 questions from real Lite sessions:
- known items, such as the redact-logging session
- paraphrases that share no words with the answer
- exact identifiers and file paths
- date-bounded questions
- superseded memory entries
- questions with no answer, where the agent should say so

Measure session recall at 5 and 10, mean reciprocal rank, and p50 and p95 latency. Compare lexical only (`ts_rank_cd`), lexical only (BM25), vectors only, and RRF. If the vector leg adds little, revisit the embedding provider rather than dropping hybrid search. For the reuse scenario, the user grades the reuse brief.

## 9. Risks and open items

- **Undocumented endpoint.** The embeddings URL, model name and API-version header come from Archon's hard-coded constants; no public documentation was found. They may change without notice. Keep the vector profile versioned so a provider change is a re-embed, not a schema change.
- **PostgreSQL 17 image.** #76 removes the PostgreSQL 16 test fixture without adding a 17 one. Phase 2 needs an image with both pgvector and `pg_textsearch`, pinned by digest, for CI and `homeserver-dev`.
- **`pg_textsearch` deployment.** Needs `shared_preload_libraries` and a restart ([README L54-60](https://github.com/timescale/pg_textsearch/blob/1ff4a442ad4a0a797fd1045d04abe837b43e0334/README.md#L54-L60)). Linux packages are a `.deb` inside each [release](https://github.com/timescale/pg_textsearch/releases/tag/v1.6.1) zip. Windows has a documented MSVC build ([L41-51](https://github.com/timescale/pg_textsearch/blob/1ff4a442ad4a0a797fd1045d04abe837b43e0334/README.md#L41-L51)) but no binary; Lite's PostgreSQL runs in containers on Ubuntu, so this matters only for local experiments.
- **Corpus statistics.** BM25's IDF counts every row in the index, including other repositories' rows ([L569-581](https://github.com/timescale/pg_textsearch/blob/1ff4a442ad4a0a797fd1045d04abe837b43e0334/README.md#L569-L581)). Every member already reads every session (INV-1), so this leaks nothing today. Revisit if [#57](https://github.com/dunalduck0/archon-lite/issues/57) narrows the audience.
- **Who pays for system-written rows.** Rows without a member get no vector under the §4.4 rule. If too much useful text ends up lexical-only, decide whether to attribute it to the session's author.
- **Identifier tokenization.** `'simple'` keeps `redactSecrets` as one token, so a search for "redact secrets" misses it lexically. Test whether a second column split on case changes, `_` and `/` helps.

## Sources

Versions pinned for this document: Archon-Lite design at [`494d1ac`](https://github.com/dunalduck0/archon-lite/tree/494d1acde0a5823d6c898fe47f7259ed92325bea) (#76); Archon at [`2ec4cc7`](https://github.com/health-futures/archon/tree/2ec4cc7fba5eb7e62faeca1cf2e77b14e85a038c); `pg_textsearch` v1.6.1 at [`1ff4a44`](https://github.com/timescale/pg_textsearch/tree/1ff4a442ad4a0a797fd1045d04abe837b43e0334); Timescale cookbook at [`fa31e17`](https://github.com/timescale/cookbook-search/tree/fa31e174318d753bf5079d9755c017c09d7d9656); ParadeDB v0.28.3 at [`1406be6`](https://github.com/paradedb/paradedb/tree/1406be673a80ba285a2f619d3f8436766ccf0c2c); mem0 at [`01e7109`](https://github.com/mem0ai/mem0/tree/01e71093f862b7a76d83384433f7be3a955da06e).
