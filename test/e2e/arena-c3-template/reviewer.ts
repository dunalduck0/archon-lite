import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repository = "dunalduck0/archon-lite-arena-c3";
export const marker = "<!-- c3-auto-review:v1 -->";
const root = `/repos/${repository}`;
const origin = "https://api.github.com";
const checkName = "c3-node-tests";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object");
  return value as Record<string, unknown>;
}
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("Expected ID");
  return value;
}
function sameRepo(value: unknown): boolean {
  return object(value).full_name === repository;
}

/**
 * Observe metadata only; never execute/import PR content. All uncertainty fails
 * closed. No polling/retries: a later workflow_run can make a fresh observation.
 * Workflow concurrency (one group per branch, no cancellation) serializes writes.
 */
export async function review(options: { event: unknown; token: string; fetch: typeof fetch }): Promise<"posted" | "duplicate" | "ignored"> {
  let requests = 0;
  const deadline = AbortSignal.timeout(90_000);
  async function request(path: string, body?: unknown): Promise<Response> {
    if (++requests > 40 || deadline.aborted) throw new Error("Request bound");
    const response = await options.fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${options.token}`, Accept: "application/vnd.github+json",
        "Content-Type": "application/json", "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000)]),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok && response.status !== 404) throw new Error("GitHub request failed");
    return response;
  }
  async function json(response: Response): Promise<unknown> {
    if (!response.ok) throw new Error("Missing observation");
    const text = await response.text();
    if (Buffer.byteLength(text) > 1_000_000) throw new Error("Response bound");
    return JSON.parse(text);
  }
  async function get(path: string): Promise<Record<string, unknown>> {
    return object(await json(await request(path)));
  }
  async function pages(path: string, checks = false): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = [];
    let total: number | undefined;
    for (let page = 1; page <= 5; page++) {
      const current = `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`;
      const response = await request(current);
      const value = await json(response);
      const envelope = checks ? object(value) : undefined;
      const rows = envelope ? envelope.check_runs : value;
      if (!Array.isArray(rows) || rows.length > 100) throw new Error("Invalid page");
      if (envelope) {
        const count = envelope.total_count;
        if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
          count > 500 || (total !== undefined && count !== total)) throw new Error("Invalid count");
        total = count;
      }
      all.push(...rows.map(object));
      const link = response.headers.get("link");
      const next = link?.split(",").find((part) => /;\s*rel="next"/.test(part));
      if (next) {
        const expected = new URL(`${origin}${current}`);
        expected.searchParams.set("page", String(page + 1));
        const match = /^\s*<([^>]+)>;\s*rel="next"\s*$/.exec(next);
        const nextUrl = new URL(match?.[1] ?? "");
        // Compare parameters independent of GitHub's query-string ordering.
        nextUrl.searchParams.sort();
        expected.searchParams.sort();
        if (nextUrl.href !== expected.href || rows.length !== 100) throw new Error("Untrusted pagination");
      }
      if (!next && (rows.length < 100 || (total !== undefined && all.length === total))) {
        if (total !== undefined && all.length !== total) throw new Error("Incomplete pages");
        // Repeated rows indicate an unstable/incorrect pagination snapshot.
        if (new Set(all.map((row) => integer(row.id))).size !== all.length) throw new Error("Repeated rows");
        return all;
      }
      // Fetch only our constructed URL. A full reviews page without Link still
      // needs a terminal page; check-runs additionally have an exact total.
    }
    throw new Error("Page bound");
  }
  try {
    const event = object(options.event);
    const supplied = object(event.workflow_run);
    if (event.action !== "completed" || !sameRepo(event.repository) ||
      supplied.event !== "pull_request" || supplied.name !== "c3 CI" ||
      supplied.status !== "completed" || supplied.conclusion !== "success" ||
      !sameRepo(supplied.repository) || !sameRepo(supplied.head_repository)) return "ignored";
    const id = integer(supplied.id);
    const run = await get(`${root}/actions/runs/${id}`);
    const sha = run.head_sha;
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha) || sha !== supplied.head_sha ||
      run.id !== id || run.path !== ".github/workflows/ci.yml" ||
      run.workflow_id !== integer(supplied.workflow_id) ||
      run.name !== "c3 CI" || run.event !== "pull_request" ||
      run.status !== "completed" || run.conclusion !== "success" ||
      !sameRepo(run.repository) || !sameRepo(run.head_repository)) return "ignored";
    const suite = integer(run.check_suite_id);
    // This fixture supports exactly one same-repository PR per run/branch.
    if (!Array.isArray(run.pull_requests) || run.pull_requests.length !== 1) return "ignored";
    const number = integer(object(run.pull_requests[0]).number);
    const prPath = `${root}/pulls/${number}`;
    function eligible(pr: Record<string, unknown>): boolean {
      const head = object(pr.head);
      const base = object(pr.base);
      return pr.number === number && pr.state === "open" && pr.draft === false &&
        head.sha === sha && head.ref === run.head_branch &&
        sameRepo(head.repo) && sameRepo(base.repo) && base.ref === "main";
    }
    async function successfulCheck(): Promise<boolean> {
      const checks = (await pages(`${root}/commits/${sha}/check-runs?filter=all`, true))
        .filter((check) => check.name === checkName);
      if (!checks.length) return false;
      if (checks.some((check) => object(check.app).id !== 15368 ||
        object(check.app).slug !== "github-actions" || check.head_sha !== sha)) return false;
      const latest = checks.reduce((a, b) => integer(a.id) > integer(b.id) ? a : b);
      return latest.status === "completed" && latest.conclusion === "success" &&
        object(latest.check_suite).id === suite;
    }
    if (!eligible(await get(prPath)) || !await successfulCheck()) return "ignored";
    const reviews = await pages(`${prPath}/reviews`);
    const missingBody = `${marker}\nAdd a nonblank reviews/${number}.md, then push to rerun c3 CI.`;
    const approvedBody = `${marker}\nReview note present for this head.`;
    if (reviews.some((entry) => {
      const user = object(entry.user);
      return user.id === 41898282 && user.login === "github-actions[bot]" && user.type === "Bot" &&
        entry.commit_id === sha &&
        ((entry.state === "APPROVED" && entry.body === approvedBody) ||
          (entry.state === "CHANGES_REQUESTED" && entry.body === missingBody));
    })) return "duplicate";
    const noteResponse = await request(`${root}/contents/reviews/${number}.md?ref=${sha}`);
    let present = false;
    if (noteResponse.status !== 404) {
      const note = object(await json(noteResponse));
      if (note.type !== "file" || note.encoding !== "base64" ||
        typeof note.size !== "number" || !Number.isSafeInteger(note.size) ||
        note.size < 0 || note.size > 65_536 || typeof note.content !== "string" ||
        note.content.length > 90_000) return "ignored";
      const encoded = note.content.replace(/\n/g, "");
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.toString("base64") !== encoded || bytes.length !== note.size) return "ignored";
      // Fatal UTF-8 avoids treating malformed bytes as a meaningful note.
      present = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim().length > 0;
    }
    // Refresh checks and the PR immediately before mutation; pin even then.
    // GitHub has no atomic "review only if head still equals SHA" API.
    if (!await successfulCheck() || !eligible(await get(prPath))) return "ignored";
    const posted = await request(`${prPath}/reviews`, {
      commit_id: sha, event: present ? "APPROVE" : "REQUEST_CHANGES",
      body: present ? approvedBody : missingBody,
    });
    if (!posted.ok) return "ignored";
    return "posted";
  } catch {
    // Never log tokens, response bodies, untrusted note text or API error URLs.
    return "ignored";
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const event: unknown = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH ?? "", "utf8"));
  const token = process.env.GITHUB_TOKEN;
  if (!token || process.env.GITHUB_REPOSITORY !== repository) throw new Error("Invalid reviewer environment");
  console.log(`c3 automatic reviewer: ${await review({ event, token, fetch })}`);
}
