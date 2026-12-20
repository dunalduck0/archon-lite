import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkArchitecture, type ArchitectureViolation } from "./checker.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const fixturesRoot = path.join(__dirname, "fixtures");

function assertViolation(
  violations: readonly ArchitectureViolation[],
  expected: { ruleId: string; fileSuffix: string; line: number },
): void {
  const match = violations.find(
    (v) =>
      v.ruleId === expected.ruleId &&
      v.file.replace(/\\/g, "/").endsWith(expected.fileSuffix) &&
      v.line === expected.line,
  );
  assert.ok(
    match,
    `Expected violation ${JSON.stringify(expected)}, got: ${JSON.stringify(violations, null, 2)}`,
  );
  assert.ok(match.remediation.trim().length > 0, "Violation must include remediation text");
}

test("repository source and manifest satisfy A-01, A-02, and A-04", () => {
  const violations = checkArchitecture(repoRoot);
  assert.deepEqual(violations, []);
});

test("valid architecture fixture passes with zero violations", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "valid"));
  assert.deepEqual(violations, []);
});

test("invalid-forbidden-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-forbidden-edge"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/sessions/bad.ts",
    line: 1,
  });
});

test("invalid-cycle fixture fails with A-01-CYCLE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-cycle"));
  const cycleViolation = violations.find((v) => v.ruleId === "A-01-CYCLE");
  assert.ok(cycleViolation, `Expected A-01-CYCLE violation, got: ${JSON.stringify(violations)}`);
  assert.ok(cycleViolation.line >= 1);
  assert.ok(cycleViolation.remediation.trim().length > 0);
});

test("invalid-archon-dep fixture fails with A-02-MANIFEST, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-archon-dep"));
  assertViolation(violations, {
    ruleId: "A-02-MANIFEST",
    fileSuffix: "package.json",
    line: 4,
  });
});

test("invalid-azure-import fixture fails with A-02-IMPORT, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-azure-import"));
  assertViolation(violations, {
    ruleId: "A-02-IMPORT",
    fileSuffix: "src/sessions/azure.ts",
    line: 1,
  });
});

test("invalid-sdk-outside-adapter fixture fails with A-04-SDK-BOUNDARY, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-sdk-outside-adapter"));
  assertViolation(violations, {
    ruleId: "A-04-SDK-BOUNDARY",
    fileSuffix: "src/sessions/leak.ts",
    line: 1,
  });
});

test("invalid-logged-in-user fixture fails with A-04-USE-LOGGED-IN-USER, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-logged-in-user"));
  assertViolation(violations, {
    ruleId: "A-04-USE-LOGGED-IN-USER",
    fileSuffix: "src/copilot-adapter/bad-client.ts",
    line: 4,
  });
});

test("invalid-identity-reverse-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-identity-reverse-edge"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/identity/bad.ts",
    line: 1,
  });
});

test("invalid-db-outside-storage fixture fails with A-01-DB-BOUNDARY, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-db-outside-storage"));
  assertViolation(violations, {
    ruleId: "A-01-DB-BOUNDARY",
    fileSuffix: "src/web/bad-db.ts",
    line: 1,
  });
});

test("invalid-redaction-leaf fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-redaction-leaf"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/redaction/bad.ts",
    line: 1,
  });
});

test("invalid-sessions-memory-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-sessions-memory-edge"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/sessions/bad.ts",
    line: 1,
  });
});

test("invalid-memory-sessions-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-memory-sessions-edge"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/memory/bad.ts",
    line: 1,
  });
});

test("invalid-agent-tools-reverse-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(
    path.join(fixturesRoot, "invalid-agent-tools-reverse-edge"),
  );
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/copilot-adapter/bad.ts",
    line: 1,
  });
});

test("invalid-db-in-agent-tools fixture fails with A-01-DB-BOUNDARY, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-db-in-agent-tools"));
  assertViolation(violations, {
    ruleId: "A-01-DB-BOUNDARY",
    fileSuffix: "src/agent-tools/bad-db.ts",
    line: 1,
  });
});

test("invalid-github-reverse-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-github-reverse-edge"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/github/bad.ts",
    line: 1,
  });
});

test("invalid-web-github-edge fixture fails with A-01-EDGE, file, line, and remediation", () => {
  const violations = checkArchitecture(path.join(fixturesRoot, "invalid-web-github-edge"));
  assertViolation(violations, {
    ruleId: "A-01-EDGE",
    fileSuffix: "src/web/bad.ts",
    line: 1,
  });
});
