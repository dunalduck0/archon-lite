// A-06/A-07/A-08/A-09 structural checks: the repository passes, and each rule catches its
// violation with a rule ID, file, line and fix.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  checkCredentialSources,
  checkImports,
  checkLockfile,
  checkPackageScripts,
  checkProcessOwnership,
  checkStorageOwnership,
  checkTestIsolation,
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
/** The same as a type-only import. */
const typeLine = (specifier: string) => `import type { X } from ${JSON.stringify(specifier)};`;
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
  assert.ok(files.some((f) => f.path === "scripts/release-ops.ts"), "scripts/ is checked too");
  assert.deepEqual(checkImports(files).map(formatFinding), []);
  assert.deepEqual(checkTestIsolation(files).map(formatFinding), []);
  assert.deepEqual(checkStorageOwnership(files).map(formatFinding), []);
  assert.deepEqual(checkProcessOwnership(files).map(formatFinding), []);
  assert.deepEqual(checkCredentialSources(files).map(formatFinding), []);
  assert.ok(files.some((f) => f.path === "src/store/file-store.ts"));
  const processImporters = files
    .filter((f) => f.path.startsWith("src/") && importsOf(f.text).some((r) => r.specifier === "node:child_process"))
    .map((f) => f.path);
  assert.deepEqual(processImporters, ["src/devcontainer/devcontainer.ts", "src/workspaces/workspaces.ts"], "only Workspaces and DevContainer start processes (A-27, A-28)");
  const sdkImporters = files
    .filter((f) => importsOf(f.text).some((r) => r.specifier === "@github/copilot-sdk"))
    .map((f) => f.path);
  assert.deepEqual(sdkImporters, ["src/agent/copilot.ts"], "only the adapter imports the SDK (A-06)");
  const pgImporters = files.filter((f) => importsOf(f.text).some((r) => r.specifier === "pg")).map((f) => f.path);
  assert.deepEqual(pgImporters, ["src/store/postgres-store.ts", "test/pg/database.ts"], "only the Postgres store and test:pg import pg (A-14)");
});

test("tsconfig.json and package.json keep the no-build, offline test setup", () => {
  assert.deepEqual(checkTsconfig(read("tsconfig.json")).map(formatFinding), []);
  assert.deepEqual(checkPackageScripts(read("package.json")).map(formatFinding), []);
  assert.deepEqual(checkLockfile(read("package-lock.json")).map(formatFinding), []);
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
      file("src/main.ts", "./web/web.ts", "./sessions/sessions.ts", "./agent/agent.ts", "./agent/copilot.ts", "./store/file-store.ts", "./store/store.ts"),
      file("src/web/web.ts", "../sessions/sessions.ts", "./html.ts"),
      file("src/sessions/sessions.ts", "../agent/agent.ts", "../store/store.ts"),
      file("src/store/file-store.ts", "./store.ts", "node:fs/promises", "node:path"),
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

test("ARCH-01 keeps Sessions on the store interface and the store below everything else (A-09)", () => {
  const sessions = only(checkImports([file("src/sessions/sessions.ts", "../store/store.ts", "../store/file-store.ts")]), "ARCH-01", "src/sessions/sessions.ts", 3);
  assert.match(sessions.message, /sessions must not import store \(src\/store\/file-store\.ts\)/);
  only(checkImports([file("src/web/web.ts", "../store/store.ts")]), "ARCH-01", "src/web/web.ts", 2);
  only(checkImports([file("src/web/web.ts", "../store/file-store.ts")]), "ARCH-01", "src/web/web.ts", 2);
  only(checkImports([file("src/store/file-store.ts", "../sessions/sessions.ts")]), "ARCH-01", "src/store/file-store.ts", 2);
  only(checkImports([file("src/store/store.ts", "./file-store.ts")]), "ARCH-01", "src/store/store.ts", 2);
  only(checkImports([file("src/agent/copilot.ts", "../store/store.ts")]), "ARCH-01", "src/agent/copilot.ts", 2);
});

test("ARCH-01 lets Main, Web and Sessions reach Identity, and Identity only the store interface (C-10)", () => {
  assert.deepEqual(
    checkImports([
      file("src/main.ts", "./identity/identity.ts"),
      file("src/web/web.ts", "../identity/identity.ts", "../sessions/sessions.ts"),
      file("src/sessions/sessions.ts", "../identity/identity.ts", "../store/store.ts"),
      file("src/identity/identity.ts", "node:crypto", "node:fs/promises", "node:path", "../store/store.ts"),
    ]),
    [],
  );
  only(checkImports([file("src/store/file-store.ts", "../identity/identity.ts")]), "ARCH-01", "src/store/file-store.ts", 2);
  only(checkImports([file("src/agent/copilot.ts", "../identity/identity.ts")]), "ARCH-01", "src/agent/copilot.ts", 2);
  for (const target of ["../web/web.ts", "../sessions/sessions.ts", "../store/file-store.ts", "../store/postgres-store.ts", "../store/import.ts", "../main.ts", "../agent/agent.ts"]) {
    const finding = only(checkImports([file("src/identity/identity.ts", target)]), "ARCH-01", "src/identity/identity.ts", 2);
    assert.match(finding.message, /^identity must not import/);
  }
});

test("ARCH-01 keeps the GitHub stand-ins out of the product (A-24)", () => {
  for (const path of ["src/main.ts", "src/identity/identity.ts", "src/web/web.ts"]) {
    const depth = path.split("/").length - 1;
    const finding = only(checkImports([file(path, `${"../".repeat(depth)}test/support/fake-github.ts`)]), "ARCH-01", path, 2);
    assert.match(finding.message, /test\/support\/fake-github\.ts, outside src\//);
  }
});

test("ARCH-01 lets only Main run the store import, which reaches only the stores (C-09)", () => {
  assert.deepEqual(
    checkImports([
      file("src/main.ts", "./store/import.ts"),
      file("src/store/import.ts", "./store.ts", "./file-store.ts", "./postgres-store.ts", "node:fs/promises", "node:path"),
    ]),
    [],
  );
  for (const path of ["src/web/web.ts", "src/sessions/sessions.ts", "src/store/file-store.ts", "src/store/postgres-store.ts", "src/store/store.ts"]) {
    only(checkImports([file(path, "../store/import.ts")]), "ARCH-01", path, 2);
  }
  only(checkImports([file("src/store/import.ts", "../sessions/sessions.ts")]), "ARCH-01", "src/store/import.ts", 2);
  only(checkImports([file("src/store/import.ts", "../identity/identity.ts")]), "ARCH-01", "src/store/import.ts", 2);
  only(checkImports([file("src/store/import.ts", "pg")]), "ARCH-12", "src/store/import.ts", 2);
});

test("ARCH-11 leaves session files to src/store/ and keeps Sessions off the file system (A-09)", () => {
  const code = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  // Built at run time so this file does not contain the calls it describes.
  const call = (name: string, args: string) => `await ${name}(${args});`;
  assert.deepEqual(
    checkStorageOwnership([
      code("src/store/file-store.ts", call("rename", "temp, target"), call("writeFile", "x, y"), importLine("node:fs/promises")),
      code("src/main.ts", call("mkdir", "dataDir, { recursive: true }"), call("readdir", "folder")),
      code("src/web/web.ts", call("readFile", "new URL(path, import.meta.url)"), importLine("node:fs/promises")),
      // Identity owns its secret-key file (C-10).
      code("src/identity/identity.ts", call("open", "keyFile, \"wx\", 0o600")),
      code("test/support/x.ts", call("writeFile", "a, b")),
    ]),
    [],
  );
  for (const name of ["writeFile", "appendFile", "unlink", "rm", "copyFile", "truncate", "open", "createWriteStream", "writeFileSync"]) {
    const finding = only(checkStorageOwnership([code("src/main.ts", "", call(name, "file, data"))]), "ARCH-11", "src/main.ts", 3);
    assert.match(finding.message, new RegExp(name));
  }
  // Main may rename (the one-time SDK home move, C-01); nothing else outside the stores may.
  assert.deepEqual(checkStorageOwnership([code("src/main.ts", call("rename", "legacy, owner"))]), []);
  only(checkStorageOwnership([code("src/agent/copilot.ts", call("rename", "a, b"))]), "ARCH-11", "src/agent/copilot.ts", 2);
  only(checkStorageOwnership([code("src/web/web.ts", `res.on("x", () => fs.${call("writeFile", "a, b")})`)]), "ARCH-11", "src/web/web.ts", 2);
  for (const specifier of ["node:fs", "node:fs/promises", "node:path", "fs"]) {
    only(checkStorageOwnership([code("src/sessions/sessions.ts", importLine(specifier))]), "ARCH-11", "src/sessions/sessions.ts", 2);
  }
  // Methods of other objects with the same names are not file writes.
  assert.deepEqual(checkStorageOwnership([code("src/web/web.ts", "res.write(text);", "server.open?.();", "promise.then(open);")]), []);
});

test("ARCH-01 places Workspaces and DevContainer in the diagram: Main reaches both, Sessions reaches Workspaces, and neither imports src/ (C-12, C-14)", () => {
  assert.deepEqual(
    checkImports([
      file("src/main.ts", "./workspaces/workspaces.ts", "./devcontainer/devcontainer.ts"),
      { path: "src/sessions/sessions.ts", text: typeLine("../workspaces/workspaces.ts") },
      file("src/sessions/sessions.ts", "../store/store.ts"),
      file("src/workspaces/workspaces.ts", "node:child_process", "node:fs/promises"),
      file("src/devcontainer/devcontainer.ts", "node:child_process"),
    ]),
    [],
  );
  only(checkImports([file("src/sessions/sessions.ts", "../devcontainer/devcontainer.ts")]), "ARCH-01", "src/sessions/sessions.ts", 2);
  only(checkImports([file("src/web/web.ts", "../workspaces/workspaces.ts")]), "ARCH-01", "src/web/web.ts", 2);
  only(checkImports([file("src/web/web.ts", "../devcontainer/devcontainer.ts")]), "ARCH-01", "src/web/web.ts", 2);
  for (const target of ["../sessions/sessions.ts", "../store/store.ts", "../devcontainer/devcontainer.ts", "../main.ts", "../agent/agent.ts", "../identity/identity.ts"]) {
    only(checkImports([file("src/workspaces/workspaces.ts", target)]), "ARCH-01", "src/workspaces/workspaces.ts", 2);
  }
  for (const target of ["../workspaces/workspaces.ts", "../sessions/sessions.ts", "../store/store.ts"]) {
    only(checkImports([file("src/devcontainer/devcontainer.ts", target)]), "ARCH-01", "src/devcontainer/devcontainer.ts", 2);
  }
  only(checkImports([file("src/agent/copilot.ts", "./agent.ts", "../workspaces/workspaces.ts")]), "ARCH-01", "src/agent/copilot.ts", 3);
  only(checkImports([file("src/workspaces/other.ts", "../../test/support/fake-git.ts")]), "ARCH-01", "src/workspaces/other.ts", 2);
});

test("ARCH-11 lets Workspaces stage, move and remove its clones; everyone else still may not (A-09, C-12)", () => {
  const code = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  const call = (name: string, args: string) => `await ${name}(${args});`;
  assert.deepEqual(
    checkStorageOwnership([code("src/workspaces/workspaces.ts", call("rename", "staging, worktree"), call("rm", "staging, { recursive: true }"), call("writeFile", "config, \"\""))]),
    [],
  );
  const finding = only(checkStorageOwnership([code("src/devcontainer/devcontainer.ts", call("writeFile", "a, b"))]), "ARCH-11", "src/devcontainer/devcontainer.ts", 2);
  assert.match(finding.fix, /src\/workspaces\//);
  only(checkStorageOwnership([code("src/sessions/sessions.ts", call("rm", "worktree"))]), "ARCH-11", "src/sessions/sessions.ts", 2);
  only(checkStorageOwnership([code("src/web/web.ts", call("rename", "a, b"))]), "ARCH-11", "src/web/web.ts", 2);
});

test("ARCH-11 lets Agent tools write and edit files in the worktree, and no other new writer (A-09, C-13)", () => {
  const code = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  const call = (name: string, args: string) => `await ${name}(${args});`;
  assert.deepEqual(checkStorageOwnership([code("src/tools/tools.ts", call("writeFile", "target, content"), importLine("node:fs/promises"))]), []);
  const finding = only(checkStorageOwnership([code("src/agent/copilot.ts", "", call("writeFile", "a, b"))]), "ARCH-11", "src/agent/copilot.ts", 3);
  assert.match(finding.message, /src\/tools\//);
  assert.match(finding.fix, /Agent tools \(src\/tools\/\)/);
});

test("ARCH-01 and ARCH-16 place Agent tools in the diagram: interfaces of Workspaces and DevContainer only, never Sessions (C-13)", () => {
  const typed = (path: string, ...specifiers: string[]): SourceFile => ({ path, text: ["// fixture", ...specifiers.map(typeLine)].join("\n") });
  assert.deepEqual(
    checkImports([
      file("src/tools/tools.ts", "../agent/agent.ts", "node:fs/promises"),
      typed("src/tools/tools.ts", "../workspaces/workspaces.ts", "../devcontainer/devcontainer.ts", "../agent/agent.ts"),
      typed("src/sessions/sessions.ts", "../tools/tools.ts", "../workspaces/workspaces.ts"),
      file("src/main.ts", "./tools/tools.ts"),
    ]),
    [],
  );
  for (const target of ["../sessions/sessions.ts", "../store/store.ts", "../identity/identity.ts", "../agent/copilot.ts", "../web/web.ts", "../main.ts"]) {
    const finding = only(checkImports([file("src/tools/tools.ts", target)]), "ARCH-01", "src/tools/tools.ts", 2);
    assert.match(finding.message, /^tools must not import/);
  }
  for (const path of ["src/web/web.ts", "src/workspaces/workspaces.ts", "src/devcontainer/devcontainer.ts", "src/agent/copilot.ts", "src/identity/identity.ts"]) {
    only(checkImports([file(path, "../tools/tools.ts")]), "ARCH-01", path, 2);
  }
  // Values (a class, a factory) from an interface-only edge.
  for (const [path, target] of [
    ["src/tools/tools.ts", "../workspaces/workspaces.ts"],
    ["src/tools/tools.ts", "../devcontainer/devcontainer.ts"],
    ["src/sessions/sessions.ts", "../workspaces/workspaces.ts"],
    ["src/sessions/sessions.ts", "../tools/tools.ts"],
  ] as const) {
    const finding = only(checkImports([file(path, target)]), "ARCH-16", path, 2);
    assert.match(finding.fix, /import type/);
  }
  const mixed = `// fixture\n${typeLine("../workspaces/workspaces.ts")}\n${importLine("../workspaces/workspaces.ts")}`;
  only(checkImports([{ path: "src/tools/tools.ts", text: mixed }]), "ARCH-16", "src/tools/tools.ts", 3);
  only(checkImports([{ path: "src/sessions/sessions.ts", text: `// fixture\nconst t = await import("../tools/tools.ts");` }]), "ARCH-16", "src/sessions/sessions.ts", 2);
});

test("ARCH-14 lets only Workspaces and DevContainer start processes, never through a shell (A-27, A-28)", () => {
  const code = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  // Built at run time so this file does not contain the calls it describes.
  const call = (name: string, args: string) => `${name}(${args});`;
  assert.deepEqual(
    checkProcessOwnership([
      code("src/workspaces/workspaces.ts", importLine("node:child_process"), call("spawn", 'git, args, { shell: false, cwd }'), "const m = PATTERN.exec(text);"),
      code("src/devcontainer/devcontainer.ts", importLine("node:child_process"), call("spawn", "docker, args, { env, shell: false }"), `const DEV_IMAGE = "node:24-alpine@sha256:${"a".repeat(64)}";`, 'const CONTAINER_PREFIX = "c1-dc-";'),
      code("src/sessions/sessions.ts", "const name = REPOSITORY.exec(value);"),
      code("scripts/deploy.ts", importLine("node:child_process"), call("execFileSync", "ssh, args")),
      code("test/support/git-fixture.ts", importLine("node:child_process"), call("execFileSync", "git, args")),
    ]),
    [],
  );
  for (const path of ["src/main.ts", "src/sessions/sessions.ts", "src/web/web.ts", "src/agent/copilot.ts", "src/store/postgres-store.ts"]) {
    for (const specifier of ["node:child_process", "child_process"]) {
      const finding = only(checkProcessOwnership([code(path, importLine(specifier))]), "ARCH-14", path, 2);
      assert.match(finding.fix, /src\/workspaces\/.*src\/devcontainer\//);
    }
  }
  for (const launch of [call("exec", "command"), call("execSync", "command"), call("execFileSync", "git, args"), call("spawnSync", "git, args"), call("fork", "module"), call("spawn", "git, args, { shell: true }"), call("spawn", "docker, args, { shell: \"/bin/sh\" }")]) {
    only(checkProcessOwnership([code("src/workspaces/workspaces.ts", "", launch)]), "ARCH-14", "src/workspaces/workspaces.ts", 3);
    only(checkProcessOwnership([code("src/devcontainer/devcontainer.ts", `const DEV_IMAGE = "node:24-alpine@sha256:${"b".repeat(64)}"; const P = "c1-dc-";`, launch)]), "ARCH-14", "src/devcontainer/devcontainer.ts", 3);
  }
});

test("ARCH-15 keeps the dev container's image digest and c1-dc- names inside DevContainer (A-13, C-14)", () => {
  const code = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  const pinned = `const DEV_IMAGE = "node:24-alpine@sha256:${"c".repeat(64)}";`;
  const prefix = 'const CONTAINER_PREFIX = "c1-dc-";';
  assert.deepEqual(checkProcessOwnership([code("src/devcontainer/devcontainer.ts", pinned, prefix)]), []);
  for (const path of ["src/main.ts", "src/workspaces/workspaces.ts", "src/sessions/sessions.ts"]) {
    const name = only(checkProcessOwnership([code(path, "", 'const name = "c1-dc-x-1";')]), "ARCH-15", path, 3);
    assert.match(name.message, /container prefix/);
    const image = only(checkProcessOwnership([code(path, 'const image = "node:24-alpine";')]), "ARCH-15", path, 2);
    assert.match(image.message, /image/);
  }
  only(checkProcessOwnership([code("src/devcontainer/devcontainer.ts", prefix, "", 'const DEV_IMAGE = "node:24-alpine";')]), "ARCH-15", "src/devcontainer/devcontainer.ts", 4);
  only(checkProcessOwnership([code("src/devcontainer/devcontainer.ts", pinned, prefix, 'const OTHER = "node:24-alpine";')]), "ARCH-15", "src/devcontainer/devcontainer.ts", 4);
  only(checkProcessOwnership([code("src/devcontainer/devcontainer.ts", `const DEV_IMAGE = "node:24-alpine@sha256:${"c".repeat(63)}";`, prefix)]), "ARCH-15", "src/devcontainer/devcontainer.ts", 2);
  only(checkProcessOwnership([code("src/devcontainer/devcontainer.ts", pinned, 'const CONTAINER_PREFIX = "dc-";')]), "ARCH-15", "src/devcontainer/devcontainer.ts", 1);
  // Test support may name both (the fake runner and fixtures).
  assert.deepEqual(checkProcessOwnership([code("test/support/fake-runner.ts", 'const name = "c1-dc-x-1"; const image = "node:24-alpine";')]), []);
});

test("ARCH-12 keeps the pg driver inside the Postgres store, and npm test free of it (A-14, A-08)", () => {
  assert.deepEqual(
    checkImports([
      file("src/store/postgres-store.ts", "./store.ts", "pg", "node:fs/promises"),
      file("src/main.ts", "./store/postgres-store.ts", "./store/store.ts"),
      file("test/pg/postgres-store.test.ts", "../../src/store/postgres-store.ts", "./database.ts"),
      file("test/pg/database.ts", "pg"),
    ]),
    [],
  );
  for (const path of ["src/store/file-store.ts", "src/main.ts", "src/sessions/sessions.ts", "src/store/store.ts"]) {
    const finding = only(checkImports([file(path, "pg")]), "ARCH-12", path, 2);
    assert.match(finding.message, /only src\/store\/postgres-store\.ts may import pg/);
  }
  only(checkImports([file("src/web/web.ts", "pg/lib/client")]), "ARCH-12", "src/web/web.ts", 2);
  only(checkImports([file("src/store/postgres-store.ts", "../sessions/sessions.ts")]), "ARCH-01", "src/store/postgres-store.ts", 2);
  only(checkImports([file("src/sessions/sessions.ts", "../store/postgres-store.ts")]), "ARCH-01", "src/sessions/sessions.ts", 2);
  only(checkImports([file("src/store/file-store.ts", "./postgres-store.ts")]), "ARCH-01", "src/store/file-store.ts", 2);
  only(checkImports([file("test/offline/a.test.ts", "pg")]), "ARCH-08", "test/offline/a.test.ts", 2);
  only(checkImports([file("test/support/b.ts", "../pg/database.ts")]), "ARCH-08", "test/support/b.ts", 2);
});

test("ARCH-07 keeps test:pg a separate entry point that runs only test/pg/ (A-08)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const base = {
    test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"',
    "test:e2e": 'node --test "test/e2e/**/*.test.ts"',
  };
  assert.deepEqual(checkPackageScripts(pkg({ ...base, "test:pg": 'node --test --test-concurrency=1 "test/pg/**/*.test.ts"' })), []);
  for (const pgScript of ['node --test "test/**/*.test.ts"', 'node --test "test/pg/**/*.test.ts" "test/offline/**/*.test.ts"', "node scripts/x.ts"]) {
    const finding = only(checkPackageScripts(pkg({ ...base, "test:pg": pgScript })), "ARCH-07", "package.json", 6);
    assert.match(finding.message, /test:pg/);
  }
  const reached = checkPackageScripts(pkg({ ...base, test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts" "test/pg/**/*.test.ts"' }));
  assert.ok(reached.some((f) => f.rule === "ARCH-07" && /only under test\/offline/.test(f.message)), reached.map(formatFinding).join("\n"));
});

test("ARCH-13 requires every lockfile package to resolve from the public npm registry", () => {
  assert.deepEqual(checkLockfile(read("package-lock.json")).map(formatFinding), []);
  const lock = JSON.stringify(
    {
      lockfileVersion: 3,
      packages: {
        "": { name: "x" },
        "node_modules/a": { resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz" },
        "node_modules/b": { resolved: "https://example.pkgs.visualstudio.com/_packaging/feed/npm/registry/b/-/b-1.0.0.tgz" },
      },
    },
    null,
    2,
  );
  const finding = only(checkLockfile(lock), "ARCH-13", "package-lock.json", 11);
  assert.match(finding.message, /node_modules\/b/);
  assert.doesNotMatch(finding.message, /visualstudio/, "the private URL is not repeated");
  only(checkLockfile("{ nope"), "ARCH-13", "package-lock.json", 1);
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
  only(checkImports([file("src/storage/db.ts")]), "ARCH-05", "src/storage/db.ts", 1);
  assert.deepEqual(checkImports([file("src/identity/identity.ts")]), [], "Identity is in the diagram (C-10)");
  only(checkImports([file("src/access/access.ts")]), "ARCH-05", "src/access/access.ts", 1);
  assert.deepEqual(checkImports([file("src/store/file-store.ts"), file("src/store/store.ts")]), []);
});

test("ARCH-08 keeps live and browser code out of offline tests", () => {
  only(checkImports([file("test/offline/a.test.ts", "../live/smoke.ts")]), "ARCH-08", "test/offline/a.test.ts", 2);
  only(checkImports([file("test/support/b.ts", "../e2e/pages.ts")]), "ARCH-08", "test/support/b.ts", 2);
  only(checkImports([file("test/offline/c.test.ts", "playwright")]), "ARCH-08", "test/offline/c.test.ts", 2);
  only(checkImports([file("test/offline/d.test.ts", "@github/copilot-sdk")]), "ARCH-08", "test/offline/d.test.ts", 2);
  // Live and browser entry points may use them.
  assert.deepEqual(checkImports([file("test/live/device.ts", "@github/copilot-sdk", "../../src/agent/copilot.ts")]), []);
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

test("ARCH-06 type checks src/, test/ and scripts/", () => {
  const good = read("tsconfig.json");
  const line = good.split("\n").findIndex((l) => l.includes('"include"')) + 1;
  const noScripts = good.replace(', "scripts/**/*.ts"', "");
  assert.notEqual(noScripts, good, "the fixture removes scripts/ from include");
  const finding = only(checkTsconfig(noScripts), "ARCH-06", "tsconfig.json", line);
  assert.match(finding.message, /scripts\/\*\*\/\*\.ts/);
});

test("ARCH-09 keeps scripts/ independent of src/ and packages (C-07)", () => {
  assert.deepEqual(checkImports([file("scripts/deploy.ts", "node:child_process", "./lib.ts"), file("scripts/lib.ts")]), []);
  only(checkImports([file("scripts/deploy.ts", "../src/main.ts")]), "ARCH-09", "scripts/deploy.ts", 2);
  only(checkImports([file("scripts/deploy.ts", "node:fs", "../test/support/wait.ts")]), "ARCH-09", "scripts/deploy.ts", 3);
  only(checkImports([file("scripts/deploy.ts", "@github/copilot-sdk")]), "ARCH-09", "scripts/deploy.ts", 2);
});

test("ARCH-09 lets only the remote check and remote sign-in reuse the disposable Edge launcher, and nothing else outside scripts/ (C-07)", () => {
  assert.deepEqual(checkImports([file("scripts/test-remote.ts", "node:crypto", "../test/e2e/edge.ts", "./remote-check.ts")]), []);
  assert.deepEqual(checkImports([file("scripts/remote.ts", "../test/e2e/edge.ts", "./remote-check.ts")]), []);
  only(checkImports([file("scripts/deploy.ts", "../test/e2e/edge.ts")]), "ARCH-09", "scripts/deploy.ts", 2);
  only(checkImports([file("scripts/remote-check.ts", "../test/e2e/edge.ts")]), "ARCH-09", "scripts/remote-check.ts", 2);
  only(checkImports([file("scripts/remote.ts", "../test/e2e/fixture.ts")]), "ARCH-09", "scripts/remote.ts", 2);
  only(checkImports([file("scripts/test-remote.ts", "../test/e2e/edge.ts", "../src/main.ts")]), "ARCH-09", "scripts/test-remote.ts", 3);
  only(checkImports([file("scripts/test-remote.ts", "playwright-core")]), "ARCH-09", "scripts/test-remote.ts", 2);
  // Offline tests may test the remote check's steps but never import the entry points that launch Edge.
  assert.deepEqual(checkImports([file("test/offline/remote-check.test.ts", "../../scripts/remote-check.ts")]), []);
  only(checkImports([file("test/offline/x.test.ts", "../../scripts/test-remote.ts")]), "ARCH-08", "test/offline/x.test.ts", 2);
  only(checkImports([file("test/offline/x.test.ts", "../../scripts/remote.ts")]), "ARCH-08", "test/offline/x.test.ts", 2);
});

test("ARCH-07 keeps the remote check a separate entry point that npm test never reaches (A-08)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const base = {
    test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"',
    "test:e2e": 'node --test "test/e2e/**/*.test.ts"',
  };
  assert.deepEqual(checkPackageScripts(pkg({ ...base, "test:remote": "node scripts/test-remote.ts" })), []);
  const reached = only(
    checkPackageScripts(pkg({ ...base, test: `node scripts/test-remote.ts && ${base.test}`, "test:remote": "node scripts/test-remote.ts" })),
    "ARCH-07",
    "package.json",
    4,
  );
  assert.match(reached.message, /live or browser/);
  for (const remote of ['node --test "test/**/*.test.ts"', "node scripts/deploy.ts"]) {
    const finding = only(checkPackageScripts(pkg({ ...base, "test:remote": remote })), "ARCH-07", "package.json", 6);
    assert.match(finding.message, /test:remote/);
  }
});

test("ARCH-10 makes offline and browser tests give the real adapter a scripted SDK client (A-08)", () => {
  // Built at run time so this file does not contain the call it describes.
  const create = ["createCopilotAgent", "("].join("");
  const call = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  assert.deepEqual(
    checkTestIsolation([
      call("test/support/server-fixture.ts", `const a = ${create}{`, "  ...folders,", "  createClient: sdk.createClient,", "});"),
      call("test/offline/x.test.ts", `${create}{ ...folders, createClient })`),
      call("test/live/device.ts", `${create}{ ...folders, ...options })`),
      call("src/main.ts", `createAgent: (folders) => ${create}folders),`),
    ]),
    [],
  );
  only(checkTestIsolation([call("test/offline/y.test.ts", "", `${create}folders);`)]), "ARCH-10", "test/offline/y.test.ts", 3);
  only(checkTestIsolation([call("test/e2e/z.test.ts", `${create}{`, "  copilotHome,", "});")]), "ARCH-10", "test/e2e/z.test.ts", 2);
  only(checkTestIsolation([call("test/support/w.ts", `${create});`)]), "ARCH-10", "test/support/w.ts", 2);
});

test("ARCH-07 requires tsc --noEmit and offline-only discovery in npm test (A-07/A-08)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const smoke = { "test:e2e": 'node --test "test/e2e/**/*.test.ts"' };
  assert.deepEqual(checkPackageScripts(pkg({ test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"', ...smoke })), []);
  only(checkPackageScripts(pkg({ test: 'node --test "test/offline/**/*.test.ts"', ...smoke })), "ARCH-07", "package.json", 4);
  only(checkPackageScripts(pkg({ test: "tsc --noEmit && node --test", ...smoke })), "ARCH-07", "package.json", 4);
  const both = checkPackageScripts(pkg({ test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts" test/live/device.ts', ...smoke }));
  assert.deepEqual(both.map((f) => f.rule), ["ARCH-07", "ARCH-07"], both.map(formatFinding).join("\n"));
});

test("ARCH-07 refuses scripts that would run the removed OAuth stand-in or the old smokes (A-24, A-29)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const base = { test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"', "test:e2e": 'node --test "test/e2e/**/*.test.ts"' };
  assert.deepEqual(checkPackageScripts(pkg(base)), []);
  for (const [name, value] of [
    ["smoke:live", "node test/live/device.ts"],
    ["standin", "node scripts/whatever.ts"],
    ["demo", "node test/standin/oauth-standin.ts"],
    ["ubuntu", "node scripts/smoke-ubuntu.ts"],
    ["live", "node test/live/smoke.ts"],
  ]) {
    const finding = only(checkPackageScripts(pkg({ ...base, [name ?? ""]: value ?? "" })), "ARCH-07", "package.json", 6);
    assert.match(finding.message, /removed OAuth stand-in or old smoke/);
  }
});

test("ARCH-07 keeps the browser tests a separate entry point under test/e2e/ (A-08)", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: "x", scripts }, null, 2);
  const base = { test: 'tsc --noEmit && node --test "test/offline/**/*.test.ts"' };
  for (const e2e of ['node --test "test/**/*.test.ts"', 'node --test "test/e2e/**/*.test.ts" test/offline/web.test.ts', "playwright test"]) {
    const finding = only(checkPackageScripts(pkg({ ...base, "test:e2e": e2e })), "ARCH-07", "package.json", 5);
    assert.match(finding.message, /test:e2e/);
  }
  only(checkPackageScripts(pkg(base)), "ARCH-07", "package.json", 1);
});

test("ARCH-17 refuses host credentials in src/ and scripts/ and needs useLoggedInUser: false in the adapter (A-29)", () => {
  // Built at run time so this file holds no literal it describes.
  const gh = ["gh", "auth", "token"].join(" ");
  const account = ["COPILOT", "GH", "ACCOUNT", "ALICE"].join("_");
  const code = (path: string, ...lines: string[]): SourceFile => ({ path, text: ["// fixture", ...lines].join("\n") });
  const adapter = code("src/agent/copilot.ts", "const options = {", "  useLoggedInUser: false,", "};");
  assert.deepEqual(checkCredentialSources([adapter, code("scripts/release-ops.ts", "const PREPARE = `set -eu`;"), code("test/live/device.ts", `// never ${gh}`)]), []);
  const cases: Array<[SourceFile, number]> = [
    [code("scripts/release-ops.ts", "const PREPARE = `", `  ${gh} > token`, "`;"), 3],
    [code("src/main.ts", "", `const t = io.env.${account};`), 3],
    [code("scripts/ubuntu.ts", `execFile("gh", ["auth", "token"]);`), 2],
  ];
  for (const [source, line] of cases) {
    const finding = only(checkCredentialSources([adapter, source]), "ARCH-17", source.path, line);
    assert.match(finding.message, /A-29/);
  }
  const fallback = only(checkCredentialSources([code("src/agent/copilot.ts", "const options = { useLoggedInUser: true };")]), "ARCH-17", "src/agent/copilot.ts", 1);
  assert.match(fallback.message, /logged-in user/);
});