import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Canonical seed content for the existing setup script to consume. The original
// three v1 files below are byte-for-byte unchanged; new files are additive.
export const fixtureFiles: Record<string, string> = {
  "README.md": [
    "# Archon-Lite C3 acceptance fixture",
    "",
    "Managed fixture: c3-fixture-v1. No other contestant uses this repository.",
    "Create each acceptance task under its own edge/<nonce>/ directory.",
    "CI runs Node.js 24 tests without installing dependencies.",
    "A failing CI result or requested changes must prevent merging.",
    "One current approval from a different reviewer is required.",
    "",
    "The review workflow is an operator-controlled test reviewer, not an automatic code reviewer.",
    "It does not check out or execute PR code. Dispatch review.yml with pr, event and body inputs.",
    "REQUEST_CHANGES asks the agent to repair the same PR; APPROVE permits a green PR to merge.",
    "Repeat distinct change requests to test the shared three-repair limit.",
    "",
    "The source project documents recreation and acceptance in docs/test-repository.md.",
    "",
  ].join("\n"),
  ".github/workflows/ci.yml": [
    "name: c3 CI",
    "on:",
    "  pull_request:",
    "  push:",
    "    branches: [main]",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  test:",
    "    name: c3-node-tests",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: '24'",
    "      - run: node --test",
    "",
  ].join("\n"),
  ".github/workflows/review.yml": [
    "name: c3 operator review",
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      pr:",
    "        description: Pull request number",
    "        required: true",
    "        type: string",
    "      event:",
    "        description: Explicit operator review decision",
    "        required: true",
    "        type: choice",
    "        options: [REQUEST_CHANGES, APPROVE, COMMENT]",
    "        default: REQUEST_CHANGES",
    "      body:",
    "        description: Review feedback",
    "        required: true",
    "        type: string",
    "permissions:",
    "  contents: read",
    "  pull-requests: write",
    "jobs:",
    "  review:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Post the operator's review without executing PR code",
    "        env:",
    "          GH_TOKEN: ${{ github.token }}",
    "          PR_NUMBER: ${{ inputs.pr }}",
    "          REVIEW_EVENT: ${{ inputs.event }}",
    "          REVIEW_BODY: ${{ inputs.body }}",
    "        shell: bash",
    "        run: |",
    "          set -euo pipefail",
    '          [[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ ]]',
    '          case "$REVIEW_EVENT" in APPROVE|REQUEST_CHANGES|COMMENT) ;; *) exit 1 ;; esac',
    '          payload=$(jq -n --arg event "$REVIEW_EVENT" --arg body "$REVIEW_BODY" \'{event: $event, body: $body}\')',
    '          curl --fail-with-body --silent --show-error --request POST \\',
    '            -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" \\',
    '            "https://api.github.com/repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER/reviews" \\',
    '            --data "$payload"',
    "",
  ].join("\n"),
  ".github/workflows/automatic-review.yml": [
    "name: c3 automatic review",
    "on:",
    "  workflow_run:",
    '    workflows: ["c3 CI"]',
    "    types: [completed]",
    "permissions:",
    "  contents: read",
    "  actions: read",
    "  checks: read",
    "  pull-requests: write",
    "concurrency:",
    "  group: c3-automatic-review-${{ github.event.workflow_run.head_branch }}",
    "  cancel-in-progress: false",
    "jobs:",
    "  review:",
    "    if: github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.conclusion == 'success'",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 3",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          repository: ${{ github.repository }}",
    "          ref: ${{ github.workflow_sha }}",
    "          persist-credentials: false",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: '24'",
    "      - name: Observe PR metadata using trusted default-branch code only",
    "        run: node .github/c3/reviewer.ts",
    "        env:",
    "          GITHUB_TOKEN: ${{ github.token }}",
    "",
  ].join("\n"),
  ".github/c3/reviewer.ts": (await readFile(new URL("./arena-c3-template/reviewer.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n"),
  "fixture.mjs": 'export const greeting = () => "Hello C3";\n',
  "test/fixture.test.mjs": [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'import { greeting } from "../fixture.mjs";',
    'test("dependency-free C3 fixture", () => assert.equal(greeting(), "Hello C3"));',
    "",
  ].join("\n"),
};

/**
 * Offline only. Never overwrites different content, including during dry-run.
 * The caller supplies a disposable directory; symlink/junction paths are refused.
 * Returns stable managed paths for parent setup/readback. No GitHub/Git calls.
 */
export async function writeSeed(root: string, options: { dryRun?: boolean } = {}): Promise<string[]> {
  const paths = Object.keys(fixtureFiles).sort();
  const directory = resolve(root);
  // Preflight every ancestor and file before writing anything.
  for (const path of paths) {
    const target = join(directory, path);
    for (let cursor = target; ; cursor = dirname(cursor)) {
      try {
        const stat = await lstat(cursor);
        if (stat.isSymbolicLink() || (cursor === target ? !stat.isFile() : !stat.isDirectory())) {
          throw new Error(`Unsafe fixture path: ${path}`);
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      if (dirname(cursor) === cursor) break;
    }
    try {
      if (await readFile(target, "utf8") !== fixtureFiles[path]) throw new Error(`Refusing different fixture file: ${path}`);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  if (!options.dryRun) {
    for (const path of paths) {
      const target = join(directory, path);
      await mkdir(dirname(target), { recursive: true });
      try {
        await writeFile(target, fixtureFiles[path]!, { flag: "wx" });
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error;
        if (await readFile(target, "utf8") !== fixtureFiles[path]) throw new Error(`Refusing different fixture file: ${path}`);
      }
    }
  }
  return paths;
}

function isMissing(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

// Source-only offline helper, not a second provisioning CLI.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--dry-run") {
    console.log(JSON.stringify(fixtureFiles, null, 2));
  } else if (args.length === 2 && args[0] === "--write" && args[1]) {
    console.log(JSON.stringify(await writeSeed(args[1])));
  } else {
    throw new Error("Usage: node test/e2e/arena-c3-template.ts --dry-run | --write <disposable-root>");
  }
}
