// `node scripts/setup-test-repo.ts`: creates or checks c1's own test-data repository on GitHub as
// the operator (the operator's own gh login on Windows, never a product credential). Idempotent:
// it seeds `main` only while the repository is empty and then only reapplies and verifies the
// settings, Actions permissions and the `main protection` ruleset. Prints one line per step and
// exits 1 with one line on the first failure. See docs/design-docs/test-repository.md.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ARENA_REPOSITORY } from "./ubuntu.ts";

const SEED = join(dirname(fileURLToPath(import.meta.url)), "test-repo-seed");
const RULESET_NAME = "main protection";
/** Seed files that must stay identical on `main`: the CI check and the reviewer. */
const PINNED = [".github/workflows/ci.yml", ".github/workflows/review.yml"];

const SETTINGS = {
  description: "Test data for the c1 Archon-Lite contestant (scratch; PRs by the agent).",
  has_issues: true,
  has_wiki: false,
  has_projects: false,
  allow_merge_commit: true,
  allow_squash_merge: true,
  allow_rebase_merge: true,
  allow_auto_merge: false,
  allow_update_branch: true,
  delete_branch_on_merge: false,
};

const RULESET = {
  name: RULESET_NAME,
  target: "branch",
  enforcement: "active",
  bypass_actors: [],
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    {
      type: "pull_request",
      parameters: {
        allowed_merge_methods: ["merge", "squash", "rebase"],
        dismiss_stale_reviews_on_push: true,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_approving_review_count: 1,
        required_review_thread_resolution: false,
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        do_not_enforce_on_create: false,
        required_status_checks: [{ context: "test" }],
        strict_required_status_checks_policy: true,
      },
    },
  ],
};

class SetupFailure extends Error {}

function gh(args: string[], input?: unknown): string {
  const run = spawnSync("gh", input === undefined ? args : [...args, "--input", "-"], {
    encoding: "utf8",
    input: input === undefined ? undefined : JSON.stringify(input),
  });
  if (run.error) throw new SetupFailure(`gh could not start: ${run.error.message}`);
  if (run.status !== 0) {
    const reason = (run.stderr || run.stdout).trim().split("\n")[0] ?? "";
    throw Object.assign(new SetupFailure(`gh ${args.slice(0, 3).join(" ")} failed: ${reason}`), { stderr: run.stderr });
  }
  return run.stdout;
}

function exists(path: string): boolean {
  try {
    gh(["api", path, "--silent"]);
    return true;
  } catch (error) {
    if (error instanceof SetupFailure && /HTTP 404|Not Found/.test(String((error as { stderr?: string }).stderr ?? error.message))) return false;
    throw error;
  }
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
}

function seed(): void {
  const login = gh(["api", "user", "--jq", ".login"]).trim();
  const id = gh(["api", "user", "--jq", ".id"]).trim();
  const work = mkdtempSync(join(tmpdir(), "c1-test-repo-"));
  try {
    cpSync(SEED, work, { recursive: true });
    git(work, ["init", "-q", "-b", "main"]);
    git(work, ["add", "-A"]);
    git(work, [
      "-c", `user.name=${login}`, "-c", `user.email=${id}+${login}@users.noreply.github.com`, "-c", "commit.gpgsign=false",
      "commit", "-q", "-m", "Seed the c1 test-data repository",
    ]);
    git(work, ["push", "-q", `https://github.com/${ARENA_REPOSITORY}.git`, "main"]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function remoteFile(path: string): string | undefined {
  try {
    return gh(["api", `repos/${ARENA_REPOSITORY}/contents/${path}?ref=main`, "-H", "Accept: application/vnd.github.raw+json"]);
  } catch (error) {
    if (error instanceof SetupFailure) return undefined;
    throw error;
  }
}

function main(): void {
  const repo = `repos/${ARENA_REPOSITORY}`;
  if (!exists(repo)) {
    gh(["repo", "create", ARENA_REPOSITORY, "--public", "--description", SETTINGS.description]);
    console.log(`setup: created ${ARENA_REPOSITORY}`);
  } else console.log(`setup: ${ARENA_REPOSITORY} exists`);

  if (!exists(`${repo}/branches/main`)) {
    seed();
    console.log(`setup: seeded main from scripts/test-repo-seed`);
  } else console.log("setup: main exists; not reseeded");
  for (const path of PINNED) {
    const local = readFileSync(join(SEED, path), "utf8").replace(/\r\n/g, "\n");
    if (remoteFile(path) !== local) throw new SetupFailure(`${path} on main differs from scripts/test-repo-seed`);
  }
  console.log(`setup: ${PINNED.join(" and ")} on main match the seed`);

  gh(["api", "-X", "PATCH", repo, "--silent"], { ...SETTINGS, default_branch: "main" });
  console.log("setup: repository settings applied (all merge methods, update branch on, auto-merge off)");

  gh(["api", "-X", "PUT", `${repo}/actions/permissions/workflow`, "--silent"], {
    default_workflow_permissions: "read",
    can_approve_pull_request_reviews: true,
  });
  console.log("setup: Actions default token read-only; Actions may approve pull requests (the reviewer)");

  const existing = JSON.parse(gh(["api", `${repo}/rulesets`])) as { id: number; name: string }[];
  const match = existing.find((r) => r.name === RULESET_NAME);
  if (match) gh(["api", "-X", "PUT", `${repo}/rulesets/${match.id}`, "--silent"], RULESET);
  else gh(["api", "-X", "POST", `${repo}/rulesets`, "--silent"], RULESET);
  const all = JSON.parse(gh(["api", `${repo}/rulesets`])) as { id: number; name: string }[];
  if (all.length !== 1 || all[0]?.name !== RULESET_NAME) throw new SetupFailure(`expected only the ${RULESET_NAME} ruleset, found ${all.map((r) => r.name).join(", ")}`);

  const rules = JSON.parse(gh(["api", `${repo}/rules/branches/main`])) as { type: string; parameters?: Record<string, unknown> }[];
  const pr = rules.find((r) => r.type === "pull_request")?.parameters;
  const checks = rules.find((r) => r.type === "required_status_checks")?.parameters;
  const ok =
    rules.some((r) => r.type === "deletion") &&
    rules.some((r) => r.type === "non_fast_forward") &&
    pr?.required_approving_review_count === 1 &&
    pr?.dismiss_stale_reviews_on_push === true &&
    checks?.strict_required_status_checks_policy === true &&
    JSON.stringify((checks?.required_status_checks as { context: string }[] | undefined)?.map((c) => c.context)) === '["test"]';
  if (!ok) throw new SetupFailure("main's effective rules do not match the ruleset");
  console.log("setup: main requires a PR with 1 approval (stale dismissed) and an up-to-date passing `test`; no force push or deletion; no bypass");

  const perms = JSON.parse(gh(["api", `${repo}/actions/permissions/workflow`])) as { can_approve_pull_request_reviews?: boolean };
  if (perms.can_approve_pull_request_reviews !== true) throw new SetupFailure("Actions still cannot approve pull requests");
  console.log(`setup: OK — https://github.com/${ARENA_REPOSITORY}`);
}

try {
  main();
} catch (error) {
  console.error(`setup FAILED — ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
