import http from "node:http";
import { DEFAULT_TEST_PROFILES, createTestApp, createTestIdentityStore } from "../helpers/test-app.ts";
import type { SetStandinPullRequestStateInput } from "../../src/github/types.ts";

// This entry point is test-only. Production never imports or starts it.
let selectedAccount = "1001";
let sequence = 0;
const flows = new Map<string, string>();
function assertPullRequestState(value: Record<string, unknown>): asserts value is Record<string, unknown> & SetStandinPullRequestStateInput {
  if (typeof value.repo !== "string" || !value.repo ||
      typeof value.prNumber !== "number" || !Number.isInteger(value.prNumber) || value.prNumber < 1 ||
      (value.status !== undefined && !["open", "ci_failed", "changes_requested", "approved", "merged", "closed"].includes(String(value.status))) ||
      (value.headSha !== undefined && typeof value.headSha !== "string") ||
      (value.feedbackSummary !== undefined && value.feedbackSummary !== null && typeof value.feedbackSummary !== "string") ||
      (value.unresolvedReviewThreads !== undefined && (typeof value.unresolvedReviewThreads !== "number" || !Number.isInteger(value.unresolvedReviewThreads) || value.unresolvedReviewThreads < 0)) ||
      ["checksPassed", "reviewsApproved", "branchProtectionSatisfied"].some((key) => value[key] !== undefined && typeof value[key] !== "boolean")) {
    throw new Error("Invalid test PR observation");
  }
}
const identity = createTestIdentityStore({
  admittedGithubIds: (process.env.ARCHON_ADMITTED_GITHUB_IDS ?? "1001").split(","),
  initialProfiles: DEFAULT_TEST_PROFILES,
  fetch: async (input, init) => {
    const url = input.toString();
    if (url.endsWith("/login/device/code")) {
      const code = `test-device-${++sequence}`;
      flows.set(code, selectedAccount);
      return Response.json({ device_code: code, user_code: "TEST-ONLY", verification_uri: "https://github.test/device", expires_in: 600, interval: 1 });
    }
    if (url.endsWith("/login/oauth/access_token")) {
      const values = new URLSearchParams(String(init?.body));
      const account = flows.get(values.get("device_code") ?? "");
      if (!account) throw new Error("Unknown test OAuth flow");
      return Response.json({ access_token: `test-oauth-${account}`, token_type: "bearer", scope: "repo" });
    }
    if (url.endsWith("/user")) {
      const account = String(new Headers(init?.headers).get("authorization")).match(/test-oauth-(\d+)/)?.[1];
      if (!account) throw new Error("Unknown test OAuth identity");
      const profile = DEFAULT_TEST_PROFILES.find((member) => member.githubId === account);
      return Response.json({ id: Number(account), login: profile?.login ?? "outsider", avatar_url: "" });
    }
    throw new Error("Unexpected test OAuth request");
  },
  verifyCopilotEntitlement: async () => true,
});
const app = createTestApp({
  identity,
  env: { ...process.env, PORT: "0" },
  failContainerStartup: process.env.ARCHON_DEVCONTAINER_STANDIN_FAIL === "1",
});
const inner = await app.start();
const target = new URL(inner.url);
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "POST" && (req.url === "/__test/account" || req.url === "/standin/github/pr-state")) {
      let raw = "";
      for await (const chunk of req) raw += String(chunk);
      const body = JSON.parse(raw) as Record<string, unknown>;
      if (req.url === "/__test/account") {
        if (typeof body.account !== "string" || !/^\d+$/.test(body.account)) throw new Error("Invalid test account");
        selectedAccount = body.account;
        res.writeHead(200, { "Content-Type": "application/json" }); res.end("{}");
      } else {
        assertPullRequestState(body);
        const result = await app.standinGithub.setPullRequestState(body);
        res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(result));
      }
      return;
    }
    const upstream = http.request({
      hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers,
    }, (reply) => { res.writeHead(reply.statusCode ?? 502, reply.headers); reply.pipe(res); });
    upstream.on("error", (error) => { console.error(error.message); res.writeHead(502); res.end("Test upstream failed"); });
    req.on("close", () => { if (!req.complete) upstream.destroy(); });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  } catch (error) {
    console.error(error);
    res.writeHead(500); res.end("Test fixture request failed");
  }
});
server.listen(Number(process.env.PORT ?? "4301"), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.closeAllConnections();
    server.close(() => { void app.stop().then(() => process.exit(0)); });
  });
}
