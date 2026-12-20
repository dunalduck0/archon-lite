import { Pool, type PoolClient } from "pg";
import type {
  GitHubBranchRecord,
  GitHubPullRequest,
  GitHubStorageBackend,
  PullRequestStatus,
} from "./types.ts";

interface BranchRow {
  repo: string;
  branch: string;
  head_sha: string;
  pushed_by_github_id: string;
  pushed_by_login: string;
  updated_at: Date | string;
}

interface PullRequestRow {
  intent_id: string;
  session_id: string;
  run_id: string;
  repo: string;
  branch: string;
  base_branch: string;
  pr_number: number;
  url: string;
  title: string;
  body: string;
  head_sha: string;
  status: PullRequestStatus;
  created_by_github_id: string;
  created_by_login: string;
  checks_passed: boolean;
  reviews_approved: boolean;
  unresolved_review_threads: number;
  branch_protection_satisfied: boolean;
  feedback_summary: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  merged_at: Date | string | null;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rowToBranch(row: BranchRow): GitHubBranchRecord {
  return {
    repo: row.repo,
    branch: row.branch,
    headSha: row.head_sha,
    pushedByGithubId: row.pushed_by_github_id,
    pushedByLogin: row.pushed_by_login,
    updatedAt: toIso(row.updated_at),
  };
}

function rowToPr(row: PullRequestRow): GitHubPullRequest {
  return {
    intentId: row.intent_id,
    sessionId: row.session_id,
    runId: row.run_id,
    repo: row.repo,
    branch: row.branch,
    baseBranch: row.base_branch,
    prNumber: row.pr_number,
    url: row.url,
    title: row.title,
    body: row.body,
    headSha: row.head_sha,
    status: row.status,
    createdByGithubId: row.created_by_github_id,
    createdByLogin: row.created_by_login,
    checksPassed: row.checks_passed,
    reviewsApproved: row.reviews_approved,
    unresolvedReviewThreads: row.unresolved_review_threads,
    branchProtectionSatisfied: row.branch_protection_satisfied,
    ...(row.feedback_summary !== null ? { feedbackSummary: row.feedback_summary } : {}),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    ...(row.merged_at !== null ? { mergedAt: toIso(row.merged_at) } : {}),
  };
}

export function createPostgresGitHubBackend(databaseUrl: string): GitHubStorageBackend {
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
        // Ignore rollback failure on closed connection.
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
          CREATE TABLE IF NOT EXISTS github_branches (
            repo TEXT NOT NULL,
            branch TEXT NOT NULL,
            head_sha TEXT NOT NULL,
            pushed_by_github_id TEXT NOT NULL,
            pushed_by_login TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (repo, branch)
          );
        `);

        await client.query(`
          CREATE TABLE IF NOT EXISTS github_pull_requests (
            intent_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            run_id TEXT NOT NULL,
            repo TEXT NOT NULL,
            branch TEXT NOT NULL,
            base_branch TEXT NOT NULL,
            pr_number INTEGER NOT NULL,
            url TEXT NOT NULL,
            title TEXT NOT NULL,
            body TEXT NOT NULL DEFAULT '',
            head_sha TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('open', 'ci_failed', 'changes_requested', 'approved', 'merged', 'closed')),
            created_by_github_id TEXT NOT NULL,
            created_by_login TEXT NOT NULL,
            checks_passed BOOLEAN NOT NULL DEFAULT FALSE,
            reviews_approved BOOLEAN NOT NULL DEFAULT FALSE,
            unresolved_review_threads INTEGER NOT NULL DEFAULT 0,
            branch_protection_satisfied BOOLEAN NOT NULL DEFAULT FALSE,
            feedback_summary TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL,
            merged_at TIMESTAMPTZ NULL,
            UNIQUE (repo, pr_number)
          );
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS github_pull_requests_session_idx
            ON github_pull_requests (session_id, created_at ASC, pr_number ASC);
        `);

        await client.query(`
          CREATE INDEX IF NOT EXISTS github_pull_requests_repo_branch_idx
            ON github_pull_requests (repo, branch);
        `);
      });
    },

    async dispose(): Promise<void> {
      await pool.end();
    },

    async upsertBranch(record: GitHubBranchRecord): Promise<GitHubBranchRecord> {
      const res = await pool.query<BranchRow>(
        `INSERT INTO github_branches (repo, branch, head_sha, pushed_by_github_id, pushed_by_login, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (repo, branch) DO UPDATE SET
           head_sha = EXCLUDED.head_sha,
           pushed_by_github_id = EXCLUDED.pushed_by_github_id,
           pushed_by_login = EXCLUDED.pushed_by_login,
           updated_at = EXCLUDED.updated_at
         RETURNING repo, branch, head_sha, pushed_by_github_id, pushed_by_login, updated_at`,
        [
          record.repo,
          record.branch,
          record.headSha,
          record.pushedByGithubId,
          record.pushedByLogin,
          record.updatedAt,
        ],
      );
      return rowToBranch(res.rows[0]!);
    },

    async getBranch(repo: string, branch: string): Promise<GitHubBranchRecord | null> {
      const res = await pool.query<BranchRow>(
        `SELECT repo, branch, head_sha, pushed_by_github_id, pushed_by_login, updated_at
         FROM github_branches
         WHERE repo = $1 AND branch = $2`,
        [repo, branch],
      );
      return res.rows[0] ? rowToBranch(res.rows[0]) : null;
    },

    async createPullRequest(input): Promise<GitHubPullRequest> {
      return withTransaction(async (client) => {
        const existing = await client.query<PullRequestRow>(
          `SELECT * FROM github_pull_requests WHERE intent_id = $1 FOR UPDATE`,
          [input.intentId],
        );
        if (existing.rows[0]) {
          return rowToPr(existing.rows[0]);
        }

        // Advisory lock scoped to repo to allocate sequential PR numbers safely.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [input.repo]);
        const maxRes = await client.query<{ next_num: number }>(
          `SELECT COALESCE(MAX(pr_number), 0) + 1 AS next_num
           FROM github_pull_requests
           WHERE repo = $1`,
          [input.repo],
        );
        const prNumber = Number(maxRes.rows[0]?.next_num ?? 1);
        const url = `https://github.com/${input.repo}/pull/${prNumber}`;

        const inserted = await client.query<PullRequestRow>(
          `INSERT INTO github_pull_requests (
             intent_id, session_id, run_id, repo, branch, base_branch, pr_number, url,
             title, body, head_sha, status, created_by_github_id, created_by_login,
             checks_passed, reviews_approved, unresolved_review_threads, branch_protection_satisfied,
             feedback_summary, created_at, updated_at, merged_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open', $12, $13, FALSE, FALSE, 0, FALSE, NULL, $14, $14, NULL)
           RETURNING *`,
          [
            input.intentId,
            input.sessionId,
            input.runId,
            input.repo,
            input.branch,
            input.baseBranch,
            prNumber,
            url,
            input.title,
            input.body,
            input.headSha,
            input.createdByGithubId,
            input.createdByLogin,
            input.now,
          ],
        );
        return rowToPr(inserted.rows[0]!);
      });
    },

    async getPullRequest(repo: string, prNumber: number): Promise<GitHubPullRequest | null> {
      const res = await pool.query<PullRequestRow>(
        `SELECT * FROM github_pull_requests WHERE repo = $1 AND pr_number = $2`,
        [repo, prNumber],
      );
      return res.rows[0] ? rowToPr(res.rows[0]) : null;
    },

    async findPullRequestByIntent(intentId: string): Promise<GitHubPullRequest | null> {
      const res = await pool.query<PullRequestRow>(
        `SELECT * FROM github_pull_requests WHERE intent_id = $1`,
        [intentId],
      );
      return res.rows[0] ? rowToPr(res.rows[0]) : null;
    },

    async listSessionPullRequests(sessionId: string): Promise<GitHubPullRequest[]> {
      const res = await pool.query<PullRequestRow>(
        `SELECT * FROM github_pull_requests
         WHERE session_id = $1
         ORDER BY created_at ASC, pr_number ASC`,
        [sessionId],
      );
      return res.rows.map(rowToPr);
    },

    async updateOpenPullRequestsForBranch(
      repo: string,
      branch: string,
      headSha: string,
      now: string,
    ): Promise<GitHubPullRequest[]> {
      const res = await pool.query<PullRequestRow>(
        `UPDATE github_pull_requests
         SET head_sha = $3,
             status = 'open',
             checks_passed = FALSE,
             reviews_approved = FALSE,
             branch_protection_satisfied = FALSE,
             updated_at = $4
         WHERE repo = $1 AND branch = $2 AND status NOT IN ('merged', 'closed')
         RETURNING *`,
        [repo, branch, headSha, now],
      );
      return res.rows.map(rowToPr);
    },

    async updatePullRequestState(repo, prNumber, patch): Promise<GitHubPullRequest | null> {
      return withTransaction(async (client) => {
        const currentRes = await client.query<PullRequestRow>(
          `SELECT * FROM github_pull_requests WHERE repo = $1 AND pr_number = $2 FOR UPDATE`,
          [repo, prNumber],
        );
        const existing = currentRes.rows[0];
        if (!existing) {
          return null;
        }
        const nextStatus: PullRequestStatus = patch.status ?? existing.status;
        const nextHeadSha = patch.headSha ?? existing.head_sha;
        const nextChecksPassed =
          patch.checksPassed !== undefined
            ? patch.checksPassed
            : nextStatus === "approved" || nextStatus === "merged"
              ? true
              : nextStatus === "ci_failed"
                ? false
                : existing.checks_passed;
        const nextReviewsApproved =
          patch.reviewsApproved !== undefined
            ? patch.reviewsApproved
            : nextStatus === "approved" || nextStatus === "merged"
              ? true
              : nextStatus === "changes_requested"
                ? false
                : existing.reviews_approved;
        const nextUnresolved =
          patch.unresolvedReviewThreads !== undefined
            ? patch.unresolvedReviewThreads
            : nextStatus === "approved" || nextStatus === "merged"
              ? 0
              : existing.unresolved_review_threads;
        const nextProtection =
          patch.branchProtectionSatisfied !== undefined
            ? patch.branchProtectionSatisfied
            : nextStatus === "approved" || nextStatus === "merged"
              ? true
              : nextStatus === "ci_failed" || nextStatus === "changes_requested"
                ? false
                : existing.branch_protection_satisfied;
        const nextFeedback =
          patch.feedbackSummary === null
            ? null
            : patch.feedbackSummary !== undefined
              ? patch.feedbackSummary
              : existing.feedback_summary;
        const nextMergedAt =
          patch.mergedAt !== undefined
            ? patch.mergedAt
            : existing.merged_at !== null
              ? toIso(existing.merged_at)
              : null;

        const updated = await client.query<PullRequestRow>(
          `UPDATE github_pull_requests
           SET status = $3,
               head_sha = $4,
               checks_passed = $5,
               reviews_approved = $6,
               unresolved_review_threads = $7,
               branch_protection_satisfied = $8,
               feedback_summary = $9,
               merged_at = $10,
               updated_at = $11
           WHERE repo = $1 AND pr_number = $2
           RETURNING *`,
          [
            repo,
            prNumber,
            nextStatus,
            nextHeadSha,
            nextChecksPassed,
            nextReviewsApproved,
            nextUnresolved,
            nextProtection,
            nextFeedback,
            nextMergedAt,
            patch.now,
          ],
        );
        return rowToPr(updated.rows[0]!);
      });
    },

    async mergePullRequestAtomic(input) {
      return withTransaction(async (client) => {
        const res = await client.query<PullRequestRow>(
          `SELECT * FROM github_pull_requests WHERE repo = $1 AND pr_number = $2 FOR UPDATE`,
          [input.repo, input.prNumber],
        );
        const existing = res.rows[0];
        if (!existing) {
          return { outcome: "not_found" as const };
        }
        if (existing.head_sha !== input.expectedHeadSha) {
          return {
            outcome: "sha_mismatch" as const,
            expectedHeadSha: input.expectedHeadSha,
            actualHeadSha: existing.head_sha,
          };
        }
        if (existing.status === "merged") {
          return { outcome: "merged" as const, pr: rowToPr(existing) };
        }
        if (existing.status === "closed") {
          return {
            outcome: "not_mergeable" as const,
            reason: `Pull request #${existing.pr_number} is closed and cannot be merged.`,
            actualHeadSha: existing.head_sha,
          };
        }
        if (existing.status === "ci_failed") {
          return {
            outcome: "not_mergeable" as const,
            reason: `Pull request #${existing.pr_number} has failing CI checks.`,
            actualHeadSha: existing.head_sha,
          };
        }
        if (existing.status === "changes_requested") {
          return {
            outcome: "not_mergeable" as const,
            reason: `Pull request #${existing.pr_number} has requested changes.`,
            actualHeadSha: existing.head_sha,
          };
        }
        if (existing.unresolved_review_threads > 0) {
          return {
            outcome: "not_mergeable" as const,
            reason: `Pull request #${existing.pr_number} has ${existing.unresolved_review_threads} unresolved review thread(s).`,
            actualHeadSha: existing.head_sha,
          };
        }
        if (
          existing.status !== "approved" ||
          !existing.checks_passed ||
          !existing.branch_protection_satisfied
        ) {
          return {
            outcome: "not_mergeable" as const,
            reason: `Pull request #${existing.pr_number} has not satisfied required checks, reviews, and branch protection.`,
            actualHeadSha: existing.head_sha,
          };
        }

        const updated = await client.query<PullRequestRow>(
          `UPDATE github_pull_requests
           SET status = 'merged', merged_at = $3, updated_at = $3
           WHERE repo = $1 AND pr_number = $2
           RETURNING *`,
          [input.repo, input.prNumber, input.now],
        );
        return { outcome: "merged" as const, pr: rowToPr(updated.rows[0]!) };
      });
    },
  };
}
