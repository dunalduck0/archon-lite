// A-06/A-07/A-08 structural checks: the repository passes, and each rule catches its violation
// with a rule ID, file, line and fix.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  checkImports,
  checkPackageScripts,
  checkTsconfig,
  formatFinding,
  importsOf,
  loadSourceFiles,
} from "../support/structure.ts";
import type { Finding, SourceFile } from "../support/structure.ts";

const root = resolve(import.meta.dirname, "../..");
const read = (name: string) => readFileSync(resolve(root, name), "utf8");

/** Builds an import line without writing a literal import into this file. */
const importLine = (specifier: string) => `import { x } from ${JSON.stringify(specifier)};`;
const file = (path: string, ...specifiers: string[]): SourceFile => ({
  path,
  text: ["// fixture", ...specifiers.map(importLine)].join("\n"),
});

function only(findings: Finding[], rule: string, path: string, line: number): Finding {
  assert.equal(findings.length, 1, findings.map(formatFinding).join("\n"));
  const [finding] = findings;
  assert.ok(finding);
  assert.equal(finding.rule, rule);
  assert.equal(finding.file, path);
  assert.equal(finding.line, line);
  assert.ok(finding.fix.length > 0, "a remediation is given");
  assert.match(formatFinding(finding), new RegExp(`^${rule} ${path.replaceAll(".", "\\.")}:${line} .+ Fix: .+`));
  return finding;
}

test("the repository follows the component diagram, .ts imports and offline separation", () => {
  const files = loadSourceFiles(root);
  assert.ok(files.some((f) => f.path === "src/agent/copilot.ts"));
  assert.ok(files.some((f) => f.path === "test/offline/structure.test.ts"));
  assert.deepEqual(checkImports(files).map(formatFinding), []);
  const sdkImporters = files
    .filter((f) => importsOf(f.text).some((r) => r.specifier === "@github/copilot-sdk"))
    .map((f) => f.path);
  assert.deepEqual(sdkImporters, ["src/agent/copilot.ts"], "only the adapter imports the SDK (A-06)");
});

test("tsconfig.json and package.json keep the no-build, offline test setup", () => {
  assert.deepEqual(checkTsconfig(read("tsconfig.json")).map(formatFinding), []);
  assert.deepEqual(checkPackageScripts(read("package.json")).map(formatFinding), []);
});

test("importsOf finds static, re-export, side-effect and dynamic imports with lines", () => {
  const text = [
    'import a from "./a.ts";',
    'import type {',
    '  B,',
    '} from "./b.ts";',
    'export { c } from "./c.ts";',
    'import "./d.ts";',
    'const e = await import("./e.ts");',
  ].join("\n");
  assert.deepEqual(importsOf(text), [
    { specifier: "./a.ts", line: 1 },
    { specifier: "./b.ts", line: 4 },
    { specifier: "./c.ts", line: 5 },
    { specifier: "./d.ts", line: 6 },
    { specifier: "./e.ts", line: 7 },
  ]);
});

test("ARCH-01 rejects imports against the diagram", () => {
  // Allowed edges pass.
  assert.deepEqual(
    checkImports([
      file("src/main.ts", "./web/web.ts", "./sessions/sessions.ts", "./agent/agent.ts", "./agent/copilot.ts"),
      file("src/web/web.ts", "../sessions/sessions.ts", "./html.ts"),
      file("src/sessions/sessions.ts", "../agent/agent.ts"),
      file("src/agent/copilot.ts", "./agent.ts", "@github/copilot-sdk", "node:os"),
    ]),
    [],
  );
  only(checkImports([file("src/sessions/sessions.ts", "../agent/copilot.ts")]), "ARCH-01", "src/sessions/sessions.ts", 2);
  only(checkImports([file("src/web/web.ts", "../sessions/sessions.ts", "../agent/agent.ts")]), "ARCH-01", "src/web/web.ts", 3);
  only(checkImports([file("src/web/html.ts", "../main.ts")]), "ARCH-01", "src/web/html.ts", 2);
  only(checkImports([file("src/agent/agent.ts", "../sessions/sessions.ts")]), "ARCH-01", "src/agent/agent.ts", 2);
  only(checkImports([file("src/main.ts", "../test/support/wait.ts")]), "ARCH-01", "src/main.ts", 2);
});

test("ARCH-02 and ARCH-03 keep the SDK in the adapter and other packages out of src", () => {
  const sdk = only(checkImports([file("src/sessions/sessions.ts", "@github/copilot-sdk")]), "ARCH-02", "src/sessions/sessions.ts", 2);
  assert.match(sdk.message, /src\/agent\/copilot\.ts/);
  only(checkImports([file("src/web/web.ts", "@github/copilot-sdk/extension")]), "ARCH-02", "src/web/web.ts", 2);
  only(checkImports([file("src/web/web.ts", "express")]), "ARCH-03", "src/web/web.ts", 2);
  only(checkImports([file("src/main.ts", "http")]), "ARCH-03", "src/main.ts", 2);
});

test("ARCH-04 requires .ts extensions on relative imports (A-07)", () => {
  only(checkImports([file("src/web/web.ts", "./html")]), "ARCH-04", "src/web/web.ts", 2);
  only(checkImports([file("test/offline/x.test.ts", "../support/wait.js")]), "ARCH-04", "test/offline/x.test.ts", 2);
});

test("ARCH-05 flags source files outside the diagram", () => {
  only(checkImports([file("src/agent/helpers.ts")]), "ARCH-05", "src/agent/helpers.ts", 1);
});

test("ARCH-08 keeps live and browser code out of offline tests", () => {
  only(checkImports([file("test/offline/a.test.ts", "../live/smoke.ts")]), "ARCH-08", "test/offline/a.test.ts", 2);
  only(checkImports([file("test/support/b.ts", "../e2e/pages.ts")]), "ARCH-08", "test/support/b.ts", 2);
  only(checkImports([file("test/offline/c.test.ts", "playwright")]), "ARCH-08", "test/offline/c.test.ts", 2);
  only(checkImports([file("test/offline/d.test.ts", "@github/copilot-sdk")]), "ARCH-08", "test/offline/d.test.ts", 2);
  // Live and browser entry points may use them.
  assert.deepEqual(checkImports([file("test/live/smoke.ts", "@github/copilot-sdk", "../../src/agent/copilot.ts")]), []);
});

test("ARCH-06 requires the erasable-syntax compiler options (A-07)", () => {
  const good = read("tsconfig.json");
  const loose = good.replace('"erasableSyntaxOnly": true', '"erasableSyntaxOnly": false');
  const finding = only(checkTsconfig(loose), "ARCH-06", "tsconfig.json", good.split("\n").findIndex((l) => l.includes("erasableSyntaxOnly")) + 1);
  assert.match(finding.message, /erasableSyntaxOnly/);
  const missing = good.replace(/\s*"noEmit": true,/, "");
  only(checkTsconfig(missing), "ARCH-06", "tsconfig.json", 2);
  only(checkTsconfig("{ nope"), "ARCH-06", "tsconfig.json", 1);
});

test("ARCH-07 requires tsc --noEmit and offline-only discovery in npm test (A-07/A-08)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const smoke = { "smoke:live": "node test/live/smoke.ts", "test:e2e": 'node --test "test/e2e/**/*.test.ts"' };
  assert.deepEqual(checkPackageScripts(pkg({ test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"', ...smoke })), []);
  only(checkPackageScripts(pkg({ test: 'node --test "test/offline/**/*.test.ts"', ...smoke })), "ARCH-07", "package.json", 4);
  only(checkPackageScripts(pkg({ test: "tsc --noEmit && node --test", ...smoke })), "ARCH-07", "package.json", 4);
  const both = checkPackageScripts(pkg({ test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts" test/live/smoke.ts', ...smoke }));
  assert.deepEqual(both.map((f) => f.rule), ["ARCH-07", "ARCH-07"], both.map(formatFinding).join("\n"));
  only(
    checkPackageScripts(pkg({ test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"', "test:e2e": smoke["test:e2e"] })),
    "ARCH-07",
    "package.json",
    1,
  );
});

test("ARCH-07 keeps the browser tests a separate entry point under test/e2e/ (A-08)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const base = { test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"', "smoke:live": "node test/live/smoke.ts" };
  for (const e2e of ['node --test "test/**/*.test.ts"', 'node --test "test/e2e/**/*.test.ts" test/offline/web.test.ts', "playwright test"]) {
    const finding = only(checkPackageScripts(pkg({ ...base, "test:e2e": e2e })), "ARCH-07", "package.json", 6);
    assert.match(finding.message, /test:e2e/);
  }
  only(checkPackageScripts(pkg(base)), "ARCH-07", "package.json", 1);
});
