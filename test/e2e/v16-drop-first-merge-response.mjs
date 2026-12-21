// Preload hook used exclusively during v1.6 S9 live proof:
// Lets the FIRST real PUT /repos/.../pulls/:n/merge reach GitHub and succeed,
// then throws a simulated network drop so LiveGitHubAdapter must reconcile via
// GET /pulls/:n without issuing a second PUT /merge.
import { appendFileSync } from "node:fs";

const targetRepo = process.env.ARCHON_S9_DROP_MERGE_REPO;
const logPath = process.env.ARCHON_S9_DROP_MERGE_LOG;

if (targetRepo && logPath) {
  const originalFetch = globalThis.fetch;
  let mergePutCount = 0;

  globalThis.fetch = async function patchedFetch(input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const mergeRegex = new RegExp(`/repos/${targetRepo.replace("/", "\\/")}/pulls/(\\d+)/merge$`);
    const match = method === "PUT" ? mergeRegex.exec(url) : null;

    if (!match) {
      return originalFetch.call(this, input, init);
    }

    mergePutCount += 1;
    const prNumber = Number(match[1]);
    const res = await originalFetch.call(this, input, init);
    const bodyText = await res.clone().text();
    const entry = {
      timestamp: new Date().toISOString(),
      mergePutCount,
      prNumber,
      url,
      upstreamStatus: res.status,
      droppedAfterSuccess: mergePutCount === 1 && res.ok,
      upstreamBodySnippet: bodyText.slice(0, 200),
    };
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");

    if (mergePutCount === 1 && res.ok) {
      throw new TypeError("fetch failed: simulated socket hang up after GitHub squash merge");
    }

    return res;
  };
}
