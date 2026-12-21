import { Pool, type PoolClient } from "pg";
import type {
  PullRequestCiStatus,
  PullRequestDisplayState,
  PullRequestStatus,
} from "../github/index.ts";
import type {
  CommittedSessionEvent,
  PendingQuestion,
  PersistedRunRecord,
  PersistedSessionRecord,
  PersistedTurnRecord,
  PullRequestRecord,
  RunStatus,
  SaveSessionOptions,
  SessionMemberInfo,
  SessionPersistence,
  TurnKind,
  WaitingReason,
} from "./types.ts";

const MAX_RETAINED_EVENTS = 500;

interface SessionRow {
  id: string;
  title: string;
  repository: string | null;
  creator_id: string;
  creator_login: string;
  turn_holder_id: string;
  turn_holder_login: string;
  created_at: Date | string;
  updated_at: Date | string;
  sort_order: number;
  last_event_seq: number;
  last_queue_order: number;
}

interface ParticipantRow {
  session_id: string;
  github_id: string;
  login: string;
  avatar_url: string;
  position: number;
}

interface TurnRow {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  kind: TurnKind;
  content: string;
  author_id: string;
  author_login: string;
  run_id: string | null;
  request_id: string | null;
  request_fingerprint: string | null;
  created_at: Date | string;
  position: number;
}

interface RunRow {
  id: string;
  session_id: string;
  author_id: string;
  author_login: string;
  prompt: string;
  prompt_fingerprint: string | null;
  request_id: string | null;
  user_turn_id: string;
  assistant_turn_id: string;
  status: RunStatus;
  attempt_id: number;
  worktree_path: string | null;
  sdk_session_id: string | null;
  waiting_reason: WaitingReason | null;
  waiting_pr_intent_id: string | null;
  pending_question_json: PendingQuestion | null;
  answer: string | null;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  position: number;
  queue_order: number | null;
  safety_json: Pick<PersistedRunRecord, "githubWrites" | "lastConfirmedStep" | "recoveryPending" | "waitingMessage" | "consumedPrFeedbackKeys" | "pendingPrRepairContext"> | null;
}

interface PullRequestRow {
  intent_id: string;
  session_id: string;
  run_id: string;
  repo: string;
  branch: string;
  pr_number: number | null;
  url: string | null;
  title: string;
  head_sha: string;
  status: PullRequestStatus;
  pr_state: PullRequestDisplayState | null;
  ci_status: PullRequestCiStatus | null;
  repair_attempts: number;
  created_by_github_id: string;
  created_by_login: string | null;
  last_feedback_key: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface EventRow {
  session_id: string;
  seq: number;
  payload_json: CommittedSessionEvent;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function createPostgresSessionPersistence(databaseUrl: string): SessionPersistence {
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000,
    max: 10,
  });

  async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback error if connection is already closed.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    mode: "postgres",

    async migrate(): Promise<void> {
      await withTransaction(async (client) => {
        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            repository TEXT NULL,
            creator_id TEXT NOT NULL,
            creator_login TEXT NOT NULL,
            turn_holder_id TEXT NOT NULL,
            turn_holder_login TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL,
            sort_order INTEGER NOT NULL,
            last_event_seq INTEGER NOT NULL DEFAULT 0,
            last_queue_order INTEGER NOT NULL DEFAULT 0
          );
        `);

        await client.query(`
          ALTER TABLE sessions_sessions
            ADD COLUMN IF NOT EXISTS repository TEXT NULL;
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions_participants (
            session_id TEXT NOT NULL REFERENCES sessions_sessions(id) ON DELETE CASCADE,
            github_id TEXT NOT NULL,
            login TEXT NOT NULL,
            avatar_url TEXT NOT NULL DEFAULT '',
            position INTEGER NOT NULL,
            PRIMARY KEY (session_id, github_id)
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions_turns (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
            kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'agent_note')),
            content TEXT NOT NULL,
            author_id TEXT NOT NULL,
            author_login TEXT NOT NULL,
            run_id TEXT NULL,
            request_id TEXT NULL,
            request_fingerprint TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            position INTEGER NOT NULL
          );
        `);

        await client.query(`
          ALTER TABLE sessions_turns
            ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'message';
        `);
        await client.query(`
          ALTER TABLE sessions_turns
            ADD COLUMN IF NOT EXISTS request_id TEXT NULL;
        `);
        await client.query(`
          ALTER TABLE sessions_turns
            ADD COLUMN IF NOT EXISTS request_fingerprint TEXT NULL;
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS sessions_turns_session_pos_idx
            ON sessions_turns (session_id, position ASC);
        `);

        await client.query(`
          CREATE UNIQUE INDEX IF NOT EXISTS sessions_turns_agent_note_run_request_uidx
            ON sessions_turns (run_id, request_id)
            WHERE kind = 'agent_note' AND run_id IS NOT NULL AND request_id IS NOT NULL;
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions_runs (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions_sessions(id) ON DELETE CASCADE,
            author_id TEXT NOT NULL,
            author_login TEXT NOT NULL,
            prompt TEXT NOT NULL,
            prompt_fingerprint TEXT NULL,
            request_id TEXT NULL,
            user_turn_id TEXT NOT NULL,
            assistant_turn_id TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'stopped', 'blocked', 'finished', 'failed')),
            attempt_id INTEGER NOT NULL DEFAULT 0,
            worktree_path TEXT NULL,
            pending_question_json JSONB NULL,
            answer TEXT NULL,
            error_message TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            started_at TIMESTAMPTZ NULL,
            completed_at TIMESTAMPTZ NULL,
            position INTEGER NOT NULL,
            queue_order INTEGER NULL
          );
        `);

        await client.query(`
          ALTER TABLE sessions_runs
            ADD COLUMN IF NOT EXISTS prompt_fingerprint TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE sessions_runs
            ADD COLUMN IF NOT EXISTS worktree_path TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE sessions_runs
            ADD COLUMN IF NOT EXISTS sdk_session_id TEXT NULL;
        `);
        await client.query(`
          ALTER TABLE sessions_runs
            ADD COLUMN IF NOT EXISTS safety_json JSONB NULL;
        `);

        await client.query(`
          ALTER TABLE sessions_runs
            ADD COLUMN IF NOT EXISTS waiting_reason TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE sessions_runs
            ADD COLUMN IF NOT EXISTS waiting_pr_intent_id TEXT NULL;
        `);

        await client.query(`
          CREATE UNIQUE INDEX IF NOT EXISTS sessions_runs_session_request_uidx
            ON sessions_runs (session_id, request_id)
            WHERE request_id IS NOT NULL;
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS sessions_runs_session_pos_idx
            ON sessions_runs (session_id, position ASC);
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions_pull_requests (
            intent_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions_sessions(id) ON DELETE CASCADE,
            run_id TEXT NOT NULL,
            repo TEXT NOT NULL,
            branch TEXT NOT NULL,
            pr_number INTEGER NULL,
            url TEXT NULL,
            title TEXT NOT NULL,
            head_sha TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('open', 'ci_failed', 'changes_requested', 'approved', 'merged', 'closed')),
            pr_state TEXT NULL,
            ci_status TEXT NULL,
            repair_attempts INTEGER NOT NULL DEFAULT 0,
            created_by_github_id TEXT NOT NULL,
            created_by_login TEXT NULL,
            last_feedback_key TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL
          );
        `);

        await client.query(`
          ALTER TABLE sessions_pull_requests
            ADD COLUMN IF NOT EXISTS pr_state TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE sessions_pull_requests
            ADD COLUMN IF NOT EXISTS ci_status TEXT NULL;
        `);

        await client.query(`
          ALTER TABLE sessions_pull_requests
            ADD COLUMN IF NOT EXISTS created_by_login TEXT NULL;
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS sessions_pull_requests_session_idx
            ON sessions_pull_requests (session_id, created_at ASC);
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS sessions_pull_requests_run_idx
            ON sessions_pull_requests (run_id);
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS sessions_events (
            session_id TEXT NOT NULL REFERENCES sessions_sessions(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            event_type TEXT NOT NULL,
            payload_json JSONB NOT NULL,
            PRIMARY KEY (session_id, seq)
          );
        `);
      });
    },

    async loadAll(): Promise<{ nextOrder: number; sessions: PersistedSessionRecord[] }> {
      const sessionsRes = await pool.query<SessionRow>(
        `SELECT id, title, repository, creator_id, creator_login, turn_holder_id, turn_holder_login,
                created_at, updated_at, sort_order, last_event_seq, last_queue_order
         FROM sessions_sessions
         ORDER BY sort_order ASC, id ASC`,
      );

      if (sessionsRes.rows.length === 0) {
        return { nextOrder: 0, sessions: [] };
      }

      const [participantsRes, turnsRes, runsRes, prsRes, eventsRes] = await Promise.all([
        pool.query<ParticipantRow>(
          `SELECT session_id, github_id, login, avatar_url, position
           FROM sessions_participants
           ORDER BY session_id ASC, position ASC`,
        ),
        pool.query<TurnRow>(
          `SELECT id, session_id, role, kind, content, author_id, author_login,
                  run_id, request_id, request_fingerprint, created_at, position
           FROM sessions_turns
           ORDER BY session_id ASC, position ASC`,
        ),
        pool.query<RunRow>(
          `SELECT id, session_id, author_id, author_login, prompt, prompt_fingerprint, request_id,
                  user_turn_id, assistant_turn_id, status, attempt_id, worktree_path,
                  sdk_session_id, waiting_reason, waiting_pr_intent_id,
                  pending_question_json, answer, error_message,
                  created_at, started_at, completed_at, position, queue_order, safety_json
           FROM sessions_runs
           ORDER BY session_id ASC, position ASC`,
        ),
        pool.query<PullRequestRow>(
          `SELECT intent_id, session_id, run_id, repo, branch, pr_number, url, title,
                  head_sha, status, pr_state, ci_status, repair_attempts, created_by_github_id,
                  created_by_login, last_feedback_key, created_at, updated_at
           FROM sessions_pull_requests
           ORDER BY session_id ASC, created_at ASC, intent_id ASC`,
        ),
        pool.query<EventRow>(
          `SELECT session_id, seq, payload_json
           FROM sessions_events
           ORDER BY session_id ASC, seq ASC`,
        ),
      ]);

      const participantsBySession = new Map<string, SessionMemberInfo[]>();
      for (const row of participantsRes.rows) {
        let list = participantsBySession.get(row.session_id);
        if (!list) {
          list = [];
          participantsBySession.set(row.session_id, list);
        }
        list.push({
          githubId: row.github_id,
          login: row.login,
          avatarUrl: row.avatar_url,
        });
      }

      const turnsBySession = new Map<string, PersistedTurnRecord[]>();
      for (const row of turnsRes.rows) {
        let list = turnsBySession.get(row.session_id);
        if (!list) {
          list = [];
          turnsBySession.set(row.session_id, list);
        }
        list.push({
          id: row.id,
          role: row.role,
          ...(row.kind === "agent_note" ? { kind: "agent_note" as const } : {}),
          content: row.content,
          authorId: row.author_id,
          authorLogin: row.author_login,
          ...(row.run_id !== null ? { runId: row.run_id } : {}),
          ...(row.request_id !== null ? { requestId: row.request_id } : {}),
          ...(row.request_fingerprint !== null
            ? { requestFingerprint: row.request_fingerprint }
            : {}),
          createdAt: toIso(row.created_at),
        });
      }

      const runsBySession = new Map<string, PersistedRunRecord[]>();
      const requestIndexBySession = new Map<string, Record<string, string>>();
      for (const row of runsRes.rows) {
        let list = runsBySession.get(row.session_id);
        if (!list) {
          list = [];
          runsBySession.set(row.session_id, list);
        }
        const run: PersistedRunRecord = {
          ...(row.safety_json ?? {}),
          id: row.id,
          sessionId: row.session_id,
          authorId: row.author_id,
          authorLogin: row.author_login,
          prompt: row.prompt,
          ...(row.prompt_fingerprint !== null
            ? { promptFingerprint: row.prompt_fingerprint }
            : {}),
          ...(row.request_id !== null ? { requestId: row.request_id } : {}),
          userTurnId: row.user_turn_id,
          assistantTurnId: row.assistant_turn_id,
          status: row.status,
          attemptId: row.attempt_id,
          ...(row.worktree_path !== null ? { worktreePath: row.worktree_path } : {}),
          ...(row.sdk_session_id !== null ? { sdkSessionId: row.sdk_session_id } : {}),
          ...(row.waiting_reason !== null ? { waitingReason: row.waiting_reason } : {}),
          ...(row.waiting_pr_intent_id !== null
            ? { waitingPrIntentId: row.waiting_pr_intent_id }
            : {}),
          ...(row.pending_question_json !== null
            ? { pendingQuestion: row.pending_question_json }
            : {}),
          ...(row.answer !== null ? { answer: row.answer } : {}),
          ...(row.error_message !== null ? { errorMessage: row.error_message } : {}),
          createdAt: toIso(row.created_at),
          ...(row.started_at !== null ? { startedAt: toIso(row.started_at) } : {}),
          ...(row.completed_at !== null ? { completedAt: toIso(row.completed_at) } : {}),
          ...(row.queue_order !== null ? { queueOrder: row.queue_order } : {}),
        };
        list.push(run);

        if (row.request_id !== null) {
          let reqIndex = requestIndexBySession.get(row.session_id);
          if (!reqIndex) {
            reqIndex = {};
            requestIndexBySession.set(row.session_id, reqIndex);
          }
          reqIndex[row.request_id] = row.id;
        }
      }

      const prsBySession = new Map<string, PullRequestRecord[]>();
      for (const row of prsRes.rows) {
        let list = prsBySession.get(row.session_id);
        if (!list) {
          list = [];
          prsBySession.set(row.session_id, list);
        }
        list.push({
          intentId: row.intent_id,
          sessionId: row.session_id,
          runId: row.run_id,
          repo: row.repo,
          branch: row.branch,
          prNumber: row.pr_number,
          url: row.url,
          title: row.title,
          headSha: row.head_sha,
          status: row.status,
          ...(row.pr_state !== null ? { prState: row.pr_state } : {}),
          ...(row.ci_status !== null ? { ciStatus: row.ci_status } : {}),
          repairAttempts: row.repair_attempts,
          createdByGithubId: row.created_by_github_id,
          ...(row.created_by_login !== null ? { createdByLogin: row.created_by_login } : {}),
          ...(row.last_feedback_key !== null ? { lastFeedbackKey: row.last_feedback_key } : {}),
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at),
        });
      }

      const eventsBySession = new Map<string, CommittedSessionEvent[]>();
      for (const row of eventsRes.rows) {
        let list = eventsBySession.get(row.session_id);
        if (!list) {
          list = [];
          eventsBySession.set(row.session_id, list);
        }
        list.push(row.payload_json);
      }

      let nextOrder = 0;
      const sessions: PersistedSessionRecord[] = [];
      for (const row of sessionsRes.rows) {
        if (row.sort_order > nextOrder) {
          nextOrder = row.sort_order;
        }
        const events = eventsBySession.get(row.id) ?? [];
        sessions.push({
          id: row.id,
          title: row.title,
          repository: row.repository ?? null,
          creatorId: row.creator_id,
          creatorLogin: row.creator_login,
          turnHolderId: row.turn_holder_id,
          turnHolderLogin: row.turn_holder_login,
          participants: participantsBySession.get(row.id) ?? [
            { githubId: row.creator_id, login: row.creator_login, avatarUrl: "" },
          ],
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at),
          order: row.sort_order,
          lastEventSeq: row.last_event_seq,
          lastQueueOrder: row.last_queue_order,
          requestIndex: requestIndexBySession.get(row.id) ?? {},
          turns: turnsBySession.get(row.id) ?? [],
          runs: runsBySession.get(row.id) ?? [],
          pullRequests: prsBySession.get(row.id) ?? [],
          events: events.slice(-MAX_RETAINED_EVENTS),
        });
      }

      return { nextOrder, sessions };
    },

    async saveSession(
      session: PersistedSessionRecord,
      options?: SaveSessionOptions,
    ): Promise<void> {
      await withTransaction(async (client) => {
        await client.query(
          `INSERT INTO sessions_sessions (
             id, title, repository, creator_id, creator_login, turn_holder_id, turn_holder_login,
             created_at, updated_at, sort_order, last_event_seq, last_queue_order
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             repository = EXCLUDED.repository,
             turn_holder_id = EXCLUDED.turn_holder_id,
             turn_holder_login = EXCLUDED.turn_holder_login,
             updated_at = EXCLUDED.updated_at,
             sort_order = EXCLUDED.sort_order,
             last_event_seq = EXCLUDED.last_event_seq,
             last_queue_order = EXCLUDED.last_queue_order`,
          [
            session.id,
            session.title,
            session.repository ?? null,
            session.creatorId,
            session.creatorLogin,
            session.turnHolderId,
            session.turnHolderLogin,
            session.createdAt,
            session.updatedAt,
            session.order,
            session.lastEventSeq,
            session.lastQueueOrder ?? 0,
          ],
        );

        const participantsToWrite = options?.changedParticipants ?? session.participants;
        for (const participant of participantsToWrite) {
          const position = session.participants.findIndex(
            (p) => p.githubId === participant.githubId,
          );
          await client.query(
            `INSERT INTO sessions_participants (session_id, github_id, login, avatar_url, position)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (session_id, github_id) DO UPDATE SET
               login = EXCLUDED.login,
               avatar_url = EXCLUDED.avatar_url`,
            [
              session.id,
              participant.githubId,
              participant.login,
              participant.avatarUrl,
              position >= 0 ? position : 0,
            ],
          );
        }

        const turnsToWrite = options?.changedTurns ?? session.turns;
        for (const turn of turnsToWrite) {
          const position = session.turns.findIndex((t) => t.id === turn.id);
          await client.query(
            `INSERT INTO sessions_turns (
               id, session_id, role, kind, content, author_id, author_login,
               run_id, request_id, request_fingerprint, created_at, position
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT (id) DO UPDATE SET
               content = EXCLUDED.content`,
            [
              turn.id,
              session.id,
              turn.role,
              turn.kind ?? "message",
              turn.content,
              turn.authorId,
              turn.authorLogin,
              turn.runId ?? null,
              turn.requestId ?? null,
              turn.requestFingerprint ?? null,
              turn.createdAt,
              position >= 0 ? position : 0,
            ],
          );
        }

        const runsToWrite = options?.changedRuns ?? session.runs;
        for (const run of runsToWrite) {
          const position = session.runs.findIndex((r) => r.id === run.id);
          await client.query(
            `INSERT INTO sessions_runs (
               id, session_id, author_id, author_login, prompt, prompt_fingerprint, request_id,
               user_turn_id, assistant_turn_id, status, attempt_id, worktree_path,
               sdk_session_id, waiting_reason, waiting_pr_intent_id,
               pending_question_json, answer, error_message,
               created_at, started_at, completed_at, position, queue_order, safety_json
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
             ON CONFLICT (id) DO UPDATE SET
               status = EXCLUDED.status,
               attempt_id = EXCLUDED.attempt_id,
               worktree_path = EXCLUDED.worktree_path,
               sdk_session_id = EXCLUDED.sdk_session_id,
               waiting_reason = EXCLUDED.waiting_reason,
               waiting_pr_intent_id = EXCLUDED.waiting_pr_intent_id,
               pending_question_json = EXCLUDED.pending_question_json,
               answer = EXCLUDED.answer,
               error_message = EXCLUDED.error_message,
               started_at = EXCLUDED.started_at,
               completed_at = EXCLUDED.completed_at,
               queue_order = EXCLUDED.queue_order,
               safety_json = EXCLUDED.safety_json`,
            [
              run.id,
              session.id,
              run.authorId,
              run.authorLogin,
              run.prompt,
              run.promptFingerprint ?? null,
              run.requestId ?? null,
              run.userTurnId,
              run.assistantTurnId,
              run.status,
              run.attemptId,
              run.worktreePath ?? null,
              run.sdkSessionId ?? null,
              run.waitingReason ?? null,
              run.waitingPrIntentId ?? null,
              run.pendingQuestion ? JSON.stringify(run.pendingQuestion) : null,
              run.answer ?? null,
              run.errorMessage ?? null,
              run.createdAt,
              run.startedAt ?? null,
              run.completedAt ?? null,
              position >= 0 ? position : 0,
              run.queueOrder ?? null,
              JSON.stringify({
                githubWrites: run.githubWrites,
                consumedPrFeedbackKeys: run.consumedPrFeedbackKeys,
                pendingPrRepairContext: run.pendingPrRepairContext,
                lastConfirmedStep: run.lastConfirmedStep,
                recoveryPending: run.recoveryPending,
                waitingMessage: run.waitingMessage,
              }),
            ],
          );
        }

        const prsToWrite = options?.changedPullRequests ?? session.pullRequests ?? [];
        for (const pr of prsToWrite) {
          await client.query(
            `INSERT INTO sessions_pull_requests (
               intent_id, session_id, run_id, repo, branch, pr_number, url, title,
               head_sha, status, pr_state, ci_status, repair_attempts, created_by_github_id,
               created_by_login, last_feedback_key, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
             ON CONFLICT (intent_id) DO UPDATE SET
               pr_number = EXCLUDED.pr_number,
               url = EXCLUDED.url,
               title = EXCLUDED.title,
               head_sha = EXCLUDED.head_sha,
               status = EXCLUDED.status,
               pr_state = EXCLUDED.pr_state,
               ci_status = EXCLUDED.ci_status,
               repair_attempts = EXCLUDED.repair_attempts,
               created_by_login = COALESCE(EXCLUDED.created_by_login, sessions_pull_requests.created_by_login),
               last_feedback_key = EXCLUDED.last_feedback_key,
               updated_at = EXCLUDED.updated_at`,
            [
              pr.intentId,
              session.id,
              pr.runId,
              pr.repo,
              pr.branch,
              pr.prNumber,
              pr.url,
              pr.title,
              pr.headSha,
              pr.status,
              pr.prState ?? null,
              pr.ciStatus ?? null,
              pr.repairAttempts,
              pr.createdByGithubId,
              pr.createdByLogin ?? null,
              pr.lastFeedbackKey ?? null,
              pr.createdAt,
              pr.updatedAt,
            ],
          );
        }

        if (options?.appendedEvent !== undefined) {
          const evt = options.appendedEvent;
          await client.query(
            `INSERT INTO sessions_events (session_id, seq, event_type, payload_json)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (session_id, seq) DO UPDATE SET
               event_type = EXCLUDED.event_type,
               payload_json = EXCLUDED.payload_json`,
            [session.id, evt.seq, evt.type, JSON.stringify(evt)],
          );
          if (evt.seq > MAX_RETAINED_EVENTS) {
            await client.query(
              `DELETE FROM sessions_events WHERE session_id = $1 AND seq <= $2`,
              [session.id, evt.seq - MAX_RETAINED_EVENTS],
            );
          }
        }
      });
    },

    async dispose(): Promise<void> {
      await pool.end();
    },
  };
}
