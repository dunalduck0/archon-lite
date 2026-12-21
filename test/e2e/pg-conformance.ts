import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";

const name = `c3_v21_conformance_${process.pid}_${Date.now()}`;
assert.match(name, /^c3_v21_conformance_\d+_\d+$/);
const originalUrl = process.env.DATABASE_URL;
if (!originalUrl) throw new Error("DATABASE_URL is required for the isolated PostgreSQL check.");
const connection = new URL(originalUrl);
connection.pathname = "/" + name;
const databaseUrl = connection.toString();
function sql(command: string) {
  return execFileSync("docker", ["exec", "c3-postgres", "psql", "-v", "ON_ERROR_STOP=1",
    "-U", "archon", "-d", "postgres", "-Atc", command], { encoding: "utf8" }).trim();
}
sql(`CREATE DATABASE ${name}`);
const ids = Array.from({ length: 9 }, (_, index) => String(8001 + index));
const config = {
  databaseUrl, authMode: "device" as const, githubClientId: "test-no-sign-in",
  admittedGithubIds: ids, ownerGithubId: ids[0]!, cookieSecret: "postgres-conformance-isolated-test-only",
};
const first = createIdentityStore(config);
const second = createIdentityStore(config);
const memory = createMemoryStore({ databaseUrl });
try {
  await first.migrate(); await first.setAdmissionCap(ids[0]!, 10); await second.migrate();
  const result = await Promise.allSettled([
    first.admitMember(ids[0]!, { githubId: "8010", login: "test-racer-one", avatarUrl: "" }),
    second.admitMember(ids[0]!, { githubId: "8011", login: "test-racer-two", avatarUrl: "" }),
  ]);
  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(result.filter((item) => item.status === "rejected").length, 1);
  assert.equal((await first.listMembers()).length, 10);
  const rejected = result.find((item) => item.status === "rejected");
  assert.ok(rejected?.status === "rejected");
  assert.match(String(rejected.reason), /cap|maximum|full|limit/i);

  await memory.migrate();
  const created = await memory.write({ content: "first value", authorId: "8001", authorLogin: "test-owner", sourceRunId: "c3-original", requestId: "create" });
  const updated = await memory.write({ entryId: created.entry.id, content: "updated value", authorId: "8002", authorLogin: "test-editor", sourceRunId: "c3-update", requestId: "update" });
  assert.equal(updated.entry.id, created.entry.id);
  assert.equal(updated.entry.createdAt, created.entry.createdAt);
  assert.equal((await memory.read(created.entry.id))?.content, "updated value");
  const retry = await memory.write({ entryId: created.entry.id, content: "updated value", authorId: "8002", authorLogin: "test-editor", sourceRunId: "c3-update", requestId: "update" });
  assert.equal(retry.deduplicated, true);
  await assert.rejects(() => memory.write({ entryId: created.entry.id, content: "must roll back", authorId: "8002", authorLogin: "test-editor", sourceRunId: "c3-rollback", requestId: "rollback" }, {
    beforeCommit: () => { throw new Error("Intentional PostgreSQL rollback"); },
  }), /Intentional PostgreSQL rollback/);
  assert.equal((await memory.read(created.entry.id))?.content, "updated value");
  console.log(JSON.stringify({
    producedBy: "test/e2e/pg-conformance.ts", at: new Date().toISOString(),
    storage: "real PostgreSQL via independent Identity connection pools",
    admissionRace: { initialMembers: 9, cap: 10, simultaneousAdmissions: 2, accepted: 1, rejected: 1, finalMembers: 10 },
    memory: { updatedSameId: true, retryDeduplicated: true, failedCommitRolledBack: true },
    externalSignIns: 0,
  }, null, 2));
} finally {
  await Promise.all([first.dispose(), second.dispose(), memory.dispose()]);
  sql(`DROP DATABASE ${name}`);
}
