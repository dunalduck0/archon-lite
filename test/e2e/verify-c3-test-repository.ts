import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DEFAULT_C3_REPOSITORY } from "./arena-c3-config.ts";

const root = `/repos/${DEFAULT_C3_REPOSITORY}`;
const stamp = Date.now().toString(36);
const branch = `c3/fixture-proof-${stamp}`;
const evidence: Record<string, unknown> = {
  producer: "test/e2e/verify-c3-test-repository.ts", startedAt: new Date().toISOString(),
  repository: DEFAULT_C3_REPOSITORY, branch, operatorOnly: true, productAuthorshipProof: false,
};
let requests = 0;
let cleaning = false;
function request(endpoint: string, method = "GET", body?: unknown): string {
  assert.ok(requests < (cleaning ? 120 : 118), "Operator fixture proof exceeded request bound");
  requests++;
  return execFileSync("gh", ["api", "--method", method, endpoint,
    ...(body === undefined ? [] : ["--input", "-"])], {
    encoding: "utf8", timeout: 20_000, ...(body === undefined ? {} : { input: JSON.stringify(body) }),
  });
}
function api<T>(endpoint: string, method = "GET", body?: unknown): T {
  return JSON.parse(request(endpoint, method, body)) as T;
}
interface Review { id: number; state: string; commit_id: string; user: { login: string } }
function reviews(number: number): Review[] {
  const result = api<Review[]>(`${root}/pulls/${number}/reviews?per_page=100`);
  assert.ok(result.length < 100, "Proof review history exceeds its page bound");
  return result;
}
async function waitReview(number: number, head: string, state: string): Promise<Review> {
  for (let attempt = 0; attempt < 36; attempt++) {
    const found = reviews(number).find((review) => review.user.login === "github-actions[bot]" &&
      review.state === state && review.commit_id === head);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20_000));
  }
  throw new Error(`Timed out waiting for trusted ${state} review on ${head}`);
}
function put(file: string, content: string, sha?: string): { content: { sha: string }; commit: { sha: string } } {
  return api(`${root}/contents/${file}`, "PUT", {
    branch, message: `C3 operator fixture proof: ${file}`,
    content: Buffer.from(content).toString("base64"), ...(sha ? { sha } : {}),
  });
}
const actor = api<{ login: string }>("/user");
assert.equal(actor.login, "dunalduck0");
const main = api<{ object: { sha: string } }>(`${root}/git/ref/heads/main`);
let number: number | undefined;
let createdBranch = false;
let failure: unknown;
try {
  api(`${root}/git/refs`, "POST", { ref: `refs/heads/${branch}`, sha: main.object.sha });
  createdBranch = true;
  const filename = `edge/fixture-proof-${stamp}/README.md`;
  const initial = put(filename, "Operator fixture trust proof. No executable PR code.\n");
  const pr = api<{ number: number; html_url: string }>(`${root}/pulls`, "POST", {
    title: `C3 trusted reviewer operator proof ${stamp}`, base: "main", head: branch,
    body: "Operator-only fixture verification. Intentionally omit the acceptance note first; no product author or agent repair is claimed.",
  });
  number = pr.number;
  evidence.pullRequest = pr.html_url;
  evidence.initialHead = initial.commit.sha;
  evidence.requestedChanges = await waitReview(number, initial.commit.sha, "CHANGES_REQUESTED");
  const note = put(`reviews/${number}.md`, "Operator verified the dependency-free fixture and current CI; this is not product acceptance.\n");
  const firstApproval = await waitReview(number, note.commit.sha, "APPROVED");
  evidence.firstApprovedHead = note.commit.sha;
  evidence.firstApproval = firstApproval;
  const moved = put(filename, "Operator fixture trust proof, changed after approval. No executable PR code.\n", initial.content.sha);
  let dismissed = reviews(number).find((review) => review.id === firstApproval.id);
  for (let attempt = 0; dismissed?.state !== "DISMISSED" && attempt < 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    dismissed = reviews(number).find((review) => review.id === firstApproval.id);
  }
  assert.equal(dismissed?.state, "DISMISSED", "A moved head must invalidate the previous approval within the observation bound");
  const protection = api<{ required_pull_request_reviews: { dismiss_stale_reviews: boolean } }>(
    `${root}/branches/main/protection`);
  assert.equal(protection.required_pull_request_reviews.dismiss_stale_reviews, true);
  evidence.oldApprovalAfterPush = dismissed;
  evidence.finalApprovedHead = moved.commit.sha;
  evidence.finalApproval = await waitReview(number, moved.commit.sha, "APPROVED");
  const current = api<{ head: { sha: string }; state: string }>(`${root}/pulls/${number}`);
  assert.equal(current.head.sha, moved.commit.sha);
  assert.equal(current.state, "open");
  evidence.result = "pass";
} catch (error) {
  failure = error;
  evidence.result = "fail";
  evidence.error = error instanceof Error ? error.message : String(error);
} finally {
  cleaning = true;
  try {
    if (number !== undefined) api(`${root}/pulls/${number}`, "PATCH", { state: "closed" });
    if (createdBranch) request(`${root}/git/refs/heads/${branch}`, "DELETE");
    evidence.cleanup = "Closed only this proof PR and deleted only its uniquely named scratch branch";
  } catch (error) {
    evidence.cleanupError = error instanceof Error ? error.message : String(error);
    failure ??= error;
  }
  evidence.requests = requests;
  evidence.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(evidence, null, 2));
}
if (failure) throw failure;
