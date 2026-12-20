# Archon-Lite v0.5

**Goal:** Prove [Find, remember and note](../../design-docs/design.md#4-find-remember-and-note) and minimal home discovery without weakening shared identity or standalone.

## Execution policy

One parent publication, no PR or other GitHub writes. Parent owns approval, snapshots, report, commits, push and published-SHA CI. Run all commands from isolated Windows `arena/c5-mai` root after `npm ci` (Node 24), following [Environments](../../../AGENTS.md#environments). Serialize tasks and fixed-port runs. Each task owns its focused checks in `test/`, setup in `README.md` and syntax coverage in `package.json` alongside paths below. Start from a failing case; keep only sanitized evidence.

**Local gate:** `npm test`, `npm run typecheck` (syntax), `npm run test:browser` (real loopback service and disposable Edge). **Database gate:** `npm run test:ubuntu -- --store-only` stages current sources and runs `test/postgres.js` on `homeserver-dev` against owned PostgreSQL. Reuse unique c5- staging, readiness probes, conflict refusal and verified finally-cleanup throughout.

## Test approach

Offline Node for import boundaries, validation, SDK registration and disk HTTP; real Ubuntu PostgreSQL/Express for authorization, transactions, concurrency and recovery; disposable Playwright Edge locally for standalone and over LAN for shared behavior with independent HTTP/SQL observation. Substitute only GitHubOAuth and the external CopilotSDK client; explicitly select labeled Fixture for repeatable tool execution. [CI](../../../.github/workflows/ci.yml) runs `npm ci`, `npm test --if-present`, not database or Edge proof.

**Verified by inspection:** [v0.4 history](../../versions/plan-v0.4.md#progress-log) demonstrates both harnesses; `scripts/ubuntu.js` stages nested JS. Sessions already guards dispatch generations but compares literal tasks; PostgreSQL list returns ID/creation only and persists turn, not creator. SDK 1.0.34 `dist/types.d.ts` supports custom tools; current adapter excludes them. Live OAuth/HTTPS and authenticated Ubuntu SDK remain unverified, not dependencies or claims.

## Roadmap

Completed scope and dependencies: [M-01](../../versions/plan-v0.1.md#milestones), [M-02](../../versions/plan-v0.2.md#milestones), [M-03 and T-01–T-03](../../versions/plan-v0.3.md#milestones), [M-04 and T-04–T-06](../../versions/plan-v0.4.md#milestones).

```mermaid
flowchart TD
  subgraph Local["v0.1 · Windows Sessions"]
    M01["M-01 · Run, stop and reopen"]
  end
  subgraph LAN["v0.2 · Ubuntu hosting"]
    M02["M-02 · Submit from Edge and recover on Ubuntu"]
  end
  subgraph Database["v0.3 · PostgreSQL"]
    M03["M-03 · Recover LAN Sessions from PostgreSQL"]
  end
  subgraph Shared["v0.4"]
    M04["M-04 · Share Sessions"]
  end
  subgraph Recall["v0.5"]
    M05["M-05 · Find, remember and note"]
  end
  M01 --> M02 --> M03 --> M04 --> M05
```

## Milestones

### M-05 · Find, remember and note

**Depends on:** [M-04](../../versions/plan-v0.4.md#milestones).

**Owns:** T-07 through T-11 below, serially.

**Work:** Extend [C-01–C-15](../../design-docs/design.md#components-and-contracts) in trust order: protect retained content before exposing search; reuse session discovery for runtime tools and their guards for shared Memory. No Memory UI, artifact rendering, PR delivery or dev containers.

**Done when:** Local and database gates plus T-11 commands prove Flow 4 with Flows 1–3 intact ([A-01–A-10](../../design-docs/design.md#architecture-invariants)): Bob can recover Alice's attributed work, denied readers get nothing and retries never multiply writes.

#### T-07 · Protect session content

**Depends on:** [M-04](../../versions/plan-v0.4.md#milestones).

**Owns:** `src/{sessions,store,web}/`, `src/agent/index.js`, `web/app.js`.

**Work:** C-01–C-05/C-09/C-10: make A-10 reusable for writes and legacy reads through Store and Sessions, including mutation responses, errors and SDK progress split across deltas. Protect logs and display; preserve shared request equality without retaining raw secrets. Exercise redaction failure through real processing, not a substituted component.

**Done when:** Local and database gates (Flows 1–2/4; A-01–A-03/A-07/A-10): synthetic secrets absent from new disk/SQL content, captured logs, HTTP and Edge, including legacy replay/display. Redaction failure withholds content with 503, no unsafe commit or failed submission dispatch. Identical retry replays; differing shared tasks masking alike conflict (409); Stop still wins.

#### T-08 · Find sessions from home

**Depends on:** T-07.

**Owns:** `src/{sessions,store,web}/`, `web/`.

**Work:** C-01–C-04/C-09/C-10/C-12: extend protected list and ordinary links. Persist creator independently of turn; use creator and submitting accounts for participation, not viewers or claims. Do not infer unknown legacy owners. Provide reusable redacted session/transcript search and creator/participant/status/date query with filters before limits. Home uses first task or ID, minimal search, URL-backed Creator/Participant including Me and activity/creation/title ordering both ways.

**Done when:** Local and database gates (Flows 1/4; A-05/A-07–A-10): matching records beyond an unfiltered limit survive; claims and reopen preserve creator and correct participants. Independent actors resolve Me differently; anonymous/unadmitted searches return 401/403 without titles. Check all six orderings, empty title fallback and URL restoration on back/refresh without resubmission.

#### T-09 · Give each run session tools

**Depends on:** T-08.

**Owns:** `src/{sessions,store,agent}/` including planned `src/agent/tools/`, `web/app.js`.

**Work:** C-03–C-07/C-09/C-10/C-12/C-15: Sessions supplies AgentTools scoped operations and passes handlers to AgentAdapter; only it imports SDK/Fixture. Replace response-only restrictions for scoped tools alone, retaining unrelated tool denial. Exercise identical handlers via Fixture and injected SDK client. Bind current session, run generation and original actor at dispatch, not from arguments. Expose T-08 search/query, bounded read and append-only attributed current-session notes via serialized change. Commit before reply; key retries by run/operation/request ID.

**Done when:** Local and database gates (Flows 1–2/4; A-01–A-03/A-07–A-10): standalone session tools work without Memory; shared Bob reads Alice's redacted note. Inspect actual SDK session config and invoke registered handlers. Concurrent/restarted retries append once; changed actor/content conflicts 409. Reject impersonation, raw SQL, cross-session writes, history/control changes, revoked access and stale calls across Stop/Resume without mutation. Redaction failure returns 503 without disclosure.

#### T-10 · Remember across runs

**Depends on:** T-09.

**Owns:** planned `src/memory/`, `src/{store,sessions,agent}/`.

**Work:** C-03–C-07/C-09/C-11/C-14/C-15: AgentTools → Memory → Store → PostgresAdapter. Add idempotent schema and transactional shared entry create/update with ID, redacted text, acting author and source run. Reuse runtime scope, retry contract and active-generation checks at commit. Provide search, author/date query without search and read by ID. Never register Memory in standalone, even on PostgreSQL.

**Done when:** Local and database gates (Flows 2/4; A-01–A-03/A-07–A-10): independent connections and SQL confirm one committed effect under competing identical retries; replay after later update cannot overwrite it. Changed actor/content 409; rollback, outage or failed redaction 503 without partial data or leakage. Bob finds and reads Alice's entry beyond a pre-filter limit; update attribution follows writer/run. T-09 denials hold for Memory, including stale writes; no disk fallback.

#### T-11 · Recover shared decisions from Edge

**Depends on:** T-10.

**Owns:** `scripts/ubuntu.js`, `scripts/ubuntu-remote.js` and shared task paths above.

**Work:** C-01/C-02/C-07/C-08/C-11/C-13–C-15: extend [Flow 3](../../design-docs/design.md#3-windows-edge-to-ubuntu-nonce-recovery-and-cleanup) with Flow 4 using real shared Web, explicit OAuth stand-in and Fixture. Drive tools through tasks, not a test API. Extend independent session-ID-only SSH SQL and separately authenticated Ubuntu HTTP observations; correlate Memory through tool results, not a Memory page.

**Done when:** `npm run test:ubuntu` (Flows 1–4; A-01–A-10) verifies both health probes, T-08 home behavior in separate Edge profiles, Alice's search/query/write, Bob's reads, denied browsers and existing FIFO/control checks. Match fresh Edge nonce, IDs, ordered notes, Memory attribution, filters and single retry effects against HTTP/SQL across Web then same-volume database restart with Web stopped. `npm run test:ubuntu -- --force-failure` exits nonzero after live submission; `npm run test:ubuntu -- --database-only` passes timeout proof. Verify owned PIDs/listeners, container, volume, staging and profiles gone even on failure; uncertain cleanup fails.

## Progress log

[Append-only history through v0.4](../../versions/plan-v0.4.md#progress-log)

- 2026-12-20 M-04 DONE — gate: pass; verified: T-04, T-05, T-06; commands: npm test, npm run typecheck, npm run test:browser, npm run test:ubuntu; notes: parent owns commit/push/CI.
- 2026-12-20 PLAN UPDATED IN PLACE — [remote CI](../../versions/report.md) `50621888032` succeeded on `4b38a807e9cc8c890adc00e8aa7a185e76d34c95`. Parent approved v0.5 design and exact map; M-05 designed, not enforced.
- 2026-12-20 T-07 STARTED — arena/c5-mai; pre-change HEAD 4b38a807e9cc8c890adc00e8aa7a185e76d34c95; parent approves M-05 and owns commit/push/CI, no PR or live GitHub writes. Baseline npm test (15/15), npm run typecheck, npm run test:browser and git diff --check passed; M-04 DONE confirmed.
- 2026-12-20 T-07 PROGRESS — failing-first disk/HTTP/SDK tests exposed unsafe storage, missing 503 and split deltas. Added shared redaction for task/events/reasons, safe legacy reads, raw SHA256 retry equality hidden from HTTP, PostgreSQL hash persistence, SDK delta assembly and focused disk/HTTP/SQL/Edge cases. Independent simplification `claude-sonnet-5` (runtime verified) produced two applied net reductions. Local quality `gpt-5.3-codex` and security `gemini-4-neon` (runtime verified) found redactor wiring, JSON quoted credentials and response reason; fixed and added failing-first regression, plus explicit 503 for failed event redaction and syntax coverage. Final local `npm test` (19/19), `npm run typecheck`, `npm run test:browser`, `git diff --check` passed; real `npm run test:ubuntu -- --store-only` and full `npm run test:ubuntu` passed, including independent PostgreSQL/HTTP/Edge and cleanup. Parent owns publication and implementation-SHA Linux CI; no commit, push, PR or live GitHub writes by this agent.
- 2026-12-20 T-07 VERIFICATION — latest full Ubuntu nonce `c5-cf182c05677d4e54adc8a53a6f8a93e0`, session `4443c99b-5cc5-4d90-9eed-a6a885fad6fa`, run `05ee636d-8bc1-4c91-9d49-29ab26cc8ad1`; store, independent Edge/HTTP/SQL and cleanup passed. No review re-round on the uncommitted base; reviewer fixes were verified by failing-first regression and all local/real gates.
- BLOCKER: T-07 implementation-SHA Linux CI and final reviewed-SHA publication remain parent-owned; no commit/push permitted by parent. T-08–T-11 were not started: first ready item only, in plan order.
- 2026-12-20 PLANNER RESOLVED — parent explicitly reviewed T-07 and waived the parent-only CI/publication blocker for this intermediate in-progress version; parent owns the single commit at the end of M-05.
- 2026-12-20 T-07 DONE — parent accepted and marks T-07 DONE; gates and evidence above; parent waives intermediate publication/CI.
- 2026-12-20 T-08 STARTED — arena/c5-mai; pre-change HEAD 4b38a807e9cc8c890adc00e8aa7a185e76d34c95 (T-07 working tree present); parent explicitly approves T-08 only and owns commit/publication. Baseline npm test (19/19), npm run typecheck, npm run test:browser and git diff --check passed.
- 2026-12-20 T-08 PROGRESS — failing-first disk/HTTP/legacy tests exposed missing search, creator/participants and sort. Added reusable protected search/query, transcript snippets, filter-before-limit, stable creator and submitting participants, timestamps, PostgreSQL participant schema and URL-backed home controls with title/ID links. Independent simplifier `claude-sonnet-5` (runtime verified) suggested removing search/query wrappers; retained explicitly required reusable interface for T-09. Quality `gpt-5.3-codex` approved; security `gemini-4-neon` found reusable-boundary admission and malformed filters (fixed with failing-first coverage). Local npm test (22/22), npm run typecheck, npm run test:browser and git diff --check passed; real PostgreSQL store-only passed. Full Ubuntu observer was adapted in test/ to independently correlate creator/participants without changing T-11-owned scripts.
- 2026-12-20 T-08 DONE — gate: pass; verified: C-01–C-04/C-09/C-10/C-12, A-05/A-07–A-10; commands: npm test (22/22), npm run typecheck, npm run test:browser, npm run test:ubuntu -- --store-only, npm run test:ubuntu, git diff --check; notes: base 4b38a807e9cc8c890adc00e8aa7a185e76d34c95, latest Ubuntu nonce c5-f18f57ab79f54edbba73956ef897779b, session 79289695-fc37-4a52-8ba7-1f2b98e5d65c, independent Edge/HTTP/SQL and cleanup passed; parent explicitly waived intermediate CI/publication blockers and owns the single M-05 commit; no commit/push/PR. T-09 not started.
- 2026-12-20 T-07 DONE — parent proxy explicitly waives intermediate publication/CI prerequisite for the single final version commit; real local and Ubuntu gates passed. T-08 ready.
- 2026-12-20 T-09 STARTED — arena/c5-mai; pre-change HEAD 4b38a807e9cc8c890adc00e8aa7a185e76d34c95 (T-07/T-08 working tree present); parent reviewed T-08 DONE and assigns T-09 only, owns the single M-05 commit and final remote gates. Baseline npm test (22/22), npm run typecheck and git diff --check passed.
- 2026-12-20 T-09 PROGRESS — failing-first tests exposed missing scoped tools/notes. Sessions now supplies session_search/query/read/note handlers bound to current session, run generation and original actor; notes are append-only, attributed, redacted on storage/legacy reads and idempotent by run/operation/request with raw content hash conflicts. SDK exact custom allowlist denies unrelated tools; Fixture `fixture:tools <JSON array>` drives identical handlers; Web displays notes inertly; PostgreSQL stores notes and retries transactionally. Simplifier `claude-sonnet-5` (runtime verified) hoisted per-session note redaction and removed untested nested/options and object-map fixture conventions. Initial quality `gpt-5.3-codex` and security `gemini-4-neon` (runtime verified) approved except security found a nested PostgreSQL pool checkout; fixed with same-transaction admission context and added eight-session PostgreSQL concurrency coverage. Second full rounds: quality `gpt-5.3-codex` and security `gemini-4-neon` (runtime verified) approved; security verified no remaining S1. Local `npm test` (26/26), `npm run typecheck`, `npm run test:browser` (disposable Edge) and `git diff --check` passed after fix. PostgreSQL integration was added and parent explicitly owns the final real Ubuntu gate and single commit; not run here, no commit/push/PR. T-10 not started.
- DECISION: T-09 standalone note attribution is `operator` / `Standalone operator`; shared notes use the original immutable run author. Fixture task syntax is `fixture:tools <JSON array of {name,args}>`, preserving ordinary fixture responses.
- BLOCKER: T-09 final Linux PostgreSQL/Edge gate on the reviewed implementation SHA remains parent-owned; no commit or remote gate permitted to this agent by the explicit parent assignment. Parent previously waived intermediate CI/publication blockers for the single final M-05 commit.
- 2026-12-20 PLANNER RESOLVED — parent independently started the real Ubuntu T-09 gate (real store output already passing), explicitly waived intermediate CI/publication, and directed T-10 to proceed; parent owns final gate and single commit.
- 2026-12-20 T-09 DONE — parent accepted prerequisite on real store output and explicitly waived intermediate publication/CI; remaining final remote gate is parent-owned.
- 2026-12-20 T-10 STARTED — arena/c5-mai; pre-change HEAD 4b38a807e9cc8c890adc00e8aa7a185e76d34c95 (T-07–T-09 working tree present); parent assigns T-10 only, owns single commit/final remote gate. Baseline npm test (26/26), npm run typecheck, npm run test:browser and git diff --check passed.
- 2026-12-20 T-10 PROGRESS — failing-first tests exposed missing Memory tools. Added shared PostgreSQL-only Memory search/query/read/create/update through AgentTools → Memory → Store → PostgresAdapter, with runtime actor/session/run/generation guards, redacted entries and legacy reads, author/date filters before limits, raw-content retry conflicts and immutable replay snapshots after later updates. PostgreSQL transaction locks session/retry/entry; real Identity admission uses the same transaction client. Added independent-connection/SQL concurrency, rollback, legacy, stale and direct Store redaction integration; Fixture/SDK share handlers and standalone/disk never register Memory. Simplifier `claude-sonnet-5` (runtime verified) removed duplicate raw-SQL checking; quality `gpt-5.3-codex` and security `gemini-4-neon` (runtime verified) approved the final full round after Store-boundary redaction and direct Memory redactor-inheritance fixes. Local npm test (30/30), npm run typecheck, npm run test:browser (disposable Edge) and git diff --check passed. Parent owns the final real Ubuntu gate and single commit; no commit/push/PR and T-11 not started.
- BLOCKER: T-10 final real Ubuntu PostgreSQL/Edge gate on the reviewed implementation remains parent-owned and was not run here; parent explicitly waived intermediate CI/publication, not the final gate.
- 2026-12-20 PLANNER RESOLVED — parent explicitly waives intermediate blockers, owns the real full gate and single commit/CI, and directs T-11 to proceed; parent may run the real gate concurrently only after harness edits finish.
- 2026-12-20 T-10 DONE — parent accepted prerequisite and waived intermediate blockers; final real gate is parent-owned.
- 2026-12-20 T-11 STARTED — arena/c5-mai; pre-change HEAD 4b38a807e9cc8c890adc00e8aa7a185e76d34c95 (T-07–T-10 working tree present); parent assigns T-11 only and owns single commit/CI/final real gate. Baseline npm test (30/30), npm run typecheck, npm run test:browser and git diff --check passed.
- 2026-12-20 T-11 PROGRESS — failing-first offline SQL test exposed missing Memory observation; independent session-ID-only SQL now observes attributed ordered notes and Memory entries/ledger snapshots without nonces or content hashes. Shared real Edge/HTTP/SQL harness drives Alice/Bob Fixture tools through tasks: session discovery/note/read, Memory search/query/create/update/replay, redaction, home URL filters and all six sortings in separate profiles, denied browsers, retry and a Bob read after Web and same-volume PostgreSQL restarts. Existing cleanup remains in finally (PIDs/listeners/container/volume/staging/profiles); no Memory page or test API. Simplifier `claude-sonnet-5` found no net cuts; final quality `gpt-5.3-codex` and security `gemini-4-neon` approved (runtime verified; prior round approved, final round followed the async UI wait fix). `npm test` (31/31), `npm run typecheck`, `npm run test:browser`, `npm run test:ubuntu -- --selection-check`, `git diff --check` passed after fix. Full `npm run test:ubuntu`, force-failure and database-only proof remain parent-owned; no commit/push/PR or live GitHub writes by this agent. Parent may now run the final real gate after harness edits.
- 2026-12-20 T-11 DONE — parent verified full real shared Edge/HTTP/PostgreSQL flow (nonce `c5-9a5cdb2ca9494cfbbe18854e6fcf00fe`, session `e78f2d75-e72c-463d-9b3e-994077df6e66`, run `3632c100-99b5-4257-98b2-2117d49e1e2e`), forced failure after live submission and owned cleanup (expected exit 1), and database-only timeout/cleanup. Increased SSH/SQL capture to hold complete event/tool result output and tolerated disappearing `/proc` fd entries. Final local 31/31, typecheck, disposable Edge and diff check passed; M-05 ready for publication.
