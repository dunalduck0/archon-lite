// Structural checks for A-06 (imports follow the component diagram), A-07 (no build step),
// A-08 (offline tests) and A-09 (storage behind the store). Pure functions over file text so
// fixtures can prove each rule.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";

export interface SourceFile {
  /** Repository-relative path with forward slashes. */
  path: string;
  text: string;
}

export interface Finding {
  rule: string;
  file: string;
  line: number;
  message: string;
  fix: string;
}

export function formatFinding(f: Finding): string {
  return `${f.rule} ${f.file}:${f.line} ${f.message} Fix: ${f.fix}`;
}

const SDK = "@github/copilot-sdk";
const ADAPTER = "src/agent/copilot.ts";

const STORE_INTERFACE = "src/store/store.ts";
const PG_STORE = "src/store/postgres-store.ts";
const IMPORT = "src/store/import.ts";
const DRIVER = "pg";

type Component =
  | "main"
  | "web"
  | "identity"
  | "sessions"
  | "workspaces"
  | "devcontainer"
  | "tools"
  | "agent-interface"
  | "adapter"
  | "store-interface"
  | "store"
  | "pg-store"
  | "import";

/** C-01..C-14 of the design's component diagram; each interface file is its own node. */
function componentOf(path: string): Component | undefined {
  if (path === "src/main.ts") return "main";
  if (path.startsWith("src/web/")) return "web";
  if (path.startsWith("src/identity/")) return "identity";
  if (path.startsWith("src/sessions/")) return "sessions";
  if (path.startsWith("src/workspaces/")) return "workspaces";
  if (path.startsWith("src/devcontainer/")) return "devcontainer";
  if (path.startsWith("src/tools/")) return "tools";
  if (path === "src/agent/agent.ts") return "agent-interface";
  if (path === ADAPTER) return "adapter";
  if (path === STORE_INTERFACE) return "store-interface";
  if (path === PG_STORE) return "pg-store";
  if (path === IMPORT) return "import";
  if (path.startsWith("src/store/")) return "store";
  return undefined;
}

const ALLOWED: Record<Component, readonly Component[]> = {
  main: ["web", "identity", "sessions", "workspaces", "devcontainer", "tools", "agent-interface", "adapter", "store-interface", "store", "pg-store", "import"],
  web: ["identity", "sessions"],
  identity: ["store-interface"],
  sessions: ["agent-interface", "store-interface", "identity", "workspaces", "tools"],
  workspaces: [],
  devcontainer: [],
  tools: ["agent-interface", "workspaces", "devcontainer"],
  adapter: ["agent-interface"],
  "agent-interface": [],
  store: ["store-interface"],
  "store-interface": [],
  "pg-store": ["store-interface"],
  import: ["store-interface", "store", "pg-store"],
};

export interface ImportRef {
  specifier: string;
  line: number;
}

/**
 * Edges the design marks "interface only" (C-12, C-13, C-14): the importer may take types
 * from these components, never values, so it can't reach around the instance Main hands it.
 */
const INTERFACE_ONLY: Partial<Record<Component, readonly Component[]>> = {
  sessions: ["workspaces", "tools"],
  tools: ["workspaces", "devcontainer"],
};

/** True if the import at `line` of `text` is `import type …` or `export type …`. */
function typeOnlyAt(text: string, specifier: string, line: number): boolean {
  for (const match of text.matchAll(IMPORT_PATTERNS[0] as RegExp)) {
    const at = (match.index ?? 0) + match[0].lastIndexOf(specifier);
    if (match[1] === specifier && text.slice(0, at).split("\n").length === line) return /^(?:import|export)\s+type\s/.test(match[0]);
  }
  return false;
}

const IMPORT_PATTERNS = [
  /\b(?:import|export)\s[^;]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

/** Static and literal dynamic imports with the 1-based line of each specifier. */
export function importsOf(text: string): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1] ?? "";
      const at = (match.index ?? 0) + match[0].lastIndexOf(specifier);
      refs.push({ specifier, line: text.slice(0, at).split("\n").length });
    }
  }
  return refs.sort((a, b) => a.line - b.line);
}

function resolveRelative(from: string, specifier: string): string {
  return posix.normalize(posix.join(posix.dirname(from), specifier));
}

const isRelative = (specifier: string) => specifier.startsWith("./") || specifier.startsWith("../");

const BROWSER_OR_LIVE = [/^playwright/, /^@playwright\//, new RegExp(`^${SDK}`)];
/** `npm run test:remote` (C-07, Flow 4): the one script that drives Edge, through the e2e launcher. */
const REMOTE_CHECK = "scripts/test-remote.ts";
/** `npm run remote -- signin` (C-07, Flow 4): the device-flow sign-in, through the same launcher. */
const REMOTE_SIGNIN = "scripts/remote.ts";
/** The entry points that may reuse the launcher; offline tests import neither. */
const EDGE_SCRIPTS = [REMOTE_CHECK, REMOTE_SIGNIN];
const EDGE_LAUNCHER = "test/e2e/edge.ts";

/** A-06, A-07 import rules and A-08 offline separation over source and test files. */
export function checkImports(files: SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const inSrc = file.path.startsWith("src/");
    const inScripts = file.path.startsWith("scripts/");
    const offline = file.path.startsWith("test/offline/") || file.path.startsWith("test/support/");
    const from = componentOf(file.path);
    if (inSrc && from === undefined) {
      findings.push({
        rule: "ARCH-05",
        file: file.path,
        line: 1,
        message: "source file is outside the component diagram.",
        fix: "place it under src/web/, src/identity/, src/sessions/, src/workspaces/, src/devcontainer/, src/tools/ or src/store/, or in the Main or SDK adapter files the design names.",
      });
    }
    for (const { specifier, line } of importsOf(file.text)) {
      const at = { file: file.path, line };
      if (isRelative(specifier)) {
        if (!specifier.endsWith(".ts")) {
          findings.push({
            rule: "ARCH-04",
            ...at,
            message: `relative import "${specifier}" has no .ts extension (A-07).`,
            fix: "import the .ts file by its full name so Node runs it as written.",
          });
        }
        const target = resolveRelative(file.path, specifier);
        if (inScripts && !target.startsWith("scripts/") && !(EDGE_SCRIPTS.includes(file.path) && target === EDGE_LAUNCHER)) {
          findings.push({
            rule: "ARCH-09",
            ...at,
            message: `script imports ${target}, outside scripts/ (C-07).`,
            fix: `scripts run on their own: use node: built-ins and other scripts/ files only (${EDGE_SCRIPTS.join(" and ")} may also reuse ${EDGE_LAUNCHER}).`,
          });
        }
        if (inSrc && from !== undefined) {
          const to = componentOf(target);
          if (!target.startsWith("src/")) {
            findings.push({
              rule: "ARCH-01",
              ...at,
              message: `${from} imports ${target}, outside src/ (A-06).`,
              fix: "production code may import only other src/ components.",
            });
          } else if (to !== undefined && to !== from && !ALLOWED[from].includes(to)) {
            findings.push({
              rule: "ARCH-01",
              ...at,
              message: `${from} must not import ${to} (${target}) (A-06).`,
              fix: `follow the diagram: ${from} may import ${ALLOWED[from].join(", ") || "nothing else"}.`,
            });
          } else if (to !== undefined && INTERFACE_ONLY[from]?.includes(to) && !typeOnlyAt(file.text, specifier, line)) {
            findings.push({
              rule: "ARCH-16",
              ...at,
              message: `${from} imports values from ${to} (${target}); the design allows its interface only (A-06).`,
              fix: `use "import type" and take the ${to} instance Main passes in.`,
            });
          }
        }
        if (offline && (/^test\/(live|e2e|pg)\//.test(target) || EDGE_SCRIPTS.includes(target))) {
          findings.push({
            rule: "ARCH-08",
            ...at,
            message: `offline test code imports ${target} (A-08).`,
            fix: "keep npm test offline; share helpers through test/support/ instead.",
          });
        }
        continue;
      }
      if (specifier.startsWith("node:")) continue;
      if (inScripts) {
        findings.push({
          rule: "ARCH-09",
          ...at,
          message: `script imports "${specifier}", which is not a node: built-in (C-07).`,
          fix: "scripts run on their own: use node: built-ins and other scripts/ files only.",
        });
      }
      const driver = specifier === DRIVER || specifier.startsWith(`${DRIVER}/`);
      if (driver && inSrc && file.path !== PG_STORE) {
        findings.push({
          rule: "ARCH-12",
          ...at,
          message: `only ${PG_STORE} may import ${DRIVER} (A-14).`,
          fix: "reach the database through the SessionStore interface (src/store/store.ts) that the Postgres store implements.",
        });
      } else if (driver && offline) {
        findings.push({
          rule: "ARCH-08",
          ...at,
          message: `offline test code imports "${DRIVER}" (A-08); npm test needs no database.`,
          fix: "put database checks under test/pg/, which npm run test:pg runs.",
        });
      } else if (driver) {
        // test/pg/ and the Postgres store.
      } else if (specifier === SDK || specifier.startsWith(`${SDK}/`)) {
        if (inSrc && file.path !== ADAPTER) {
          findings.push({
            rule: "ARCH-02",
            ...at,
            message: `only ${ADAPTER} may import ${SDK} (A-06).`,
            fix: "use the C-04 Agent interface from src/agent/agent.ts.",
          });
        }
      } else if (inSrc) {
        findings.push({
          rule: "ARCH-03",
          ...at,
          message: `production code imports "${specifier}", which is neither a node: built-in nor the SDK.`,
          fix: 'use a "node:" built-in; new packages need design approval.',
        });
      }
      if (offline && BROWSER_OR_LIVE.some((pattern) => pattern.test(specifier))) {
        findings.push({
          rule: "ARCH-08",
          ...at,
          message: `offline test code imports "${specifier}" (A-08).`,
          fix: "offline tests use the scripted stand-in; browser and live checks live under test/e2e/ and test/live/.",
        });
      }
    }
  }
  return findings;
}

function lineOf(text: string, needle: string, fallback = 1): number {
  const index = text.indexOf(needle);
  return index < 0 ? fallback : text.slice(0, index).split("\n").length;
}

const REQUIRED_COMPILER_OPTIONS = ["erasableSyntaxOnly", "verbatimModuleSyntax", "allowImportingTsExtensions", "noEmit"];
const REQUIRED_INCLUDE = ["src/**/*.ts", "test/**/*.ts", "scripts/**/*.ts"];

/** A-07: the type check covers src/, test/ and scripts/, accepts only erasable syntax and `.ts` imports and emits nothing. */
export function checkTsconfig(text: string, file = "tsconfig.json"): Finding[] {
  let options: Record<string, unknown> = {};
  let include: unknown;
  try {
    const parsed: unknown = JSON.parse(text);
    const compilerOptions =
      typeof parsed === "object" && parsed !== null && "compilerOptions" in parsed ? parsed.compilerOptions : undefined;
    if (typeof compilerOptions === "object" && compilerOptions !== null) options = { ...compilerOptions };
    include = typeof parsed === "object" && parsed !== null && "include" in parsed ? parsed.include : undefined;
  } catch {
    return [{ rule: "ARCH-06", file, line: 1, message: "is not valid JSON.", fix: "keep tsconfig.json plain JSON." }];
  }
  const findings: Finding[] = REQUIRED_COMPILER_OPTIONS.filter((name) => options[name] !== true).map((name) => ({
    rule: "ARCH-06",
    file,
    line: lineOf(text, `"${name}"`, lineOf(text, '"compilerOptions"')),
    message: `compilerOptions.${name} must be true (A-07).`,
    fix: `set "${name}": true.`,
  }));
  const included = Array.isArray(include) ? include : [];
  for (const pattern of REQUIRED_INCLUDE.filter((p) => !included.includes(p))) {
    findings.push({
      rule: "ARCH-06",
      file,
      line: lineOf(text, '"include"'),
      message: `include must list "${pattern}" so npm test type checks it (A-07).`,
      fix: `add "${pattern}" to include.`,
    });
  }
  return findings;
}

/** File-writing calls (bare or on an fs namespace); written as a pattern so this file does not match itself. */
const FILE_WRITE =
  /(?<![\w$.])(?:(?:fs|fsp|fsPromises|promises)\.)?((?:writeFile|appendFile|rename|unlink|rmdir|rm|copyFile|cp|truncate|ftruncate|open|createWriteStream|fsync)(?:Sync)?)\s*\(/g;
const FILE_MODULE = /^(?:node:)?(?:fs|fs\/promises|path)$/;

/**
 * Owners of their own files: the stores, Identity's secret key (C-10), Workspaces' clones and
 * git folders (C-12) and Agent tools' writes and edits inside a resolved worktree (C-13).
 */
const FILE_OWNERS = ["src/store/", "src/identity/", "src/workspaces/", "src/tools/"];

/**
 * A-09: outside src/store/, production code writes no files (folders and static reads are
 * fine), except that Identity (src/identity/) keeps its own secret-key file (C-10),
 * Workspaces (src/workspaces/) stages, moves and removes its clones and keeps the empty git
 * config (C-12), Agent tools (src/tools/) write files the model asks for inside the worktree
 * (C-13), and Main may rename, for the one-time move of the old SDK home into the
 * owner's folder (C-01); users and browser sessions go through the store. Sessions does not
 * reach the file system at all, only the store, Identity and Workspaces interfaces.
 */
export function checkStorageOwnership(files: SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    if (!file.path.startsWith("src/") || FILE_OWNERS.some((owner) => file.path.startsWith(owner))) continue;
    for (const match of file.text.matchAll(FILE_WRITE)) {
      if (file.path === "src/main.ts" && match[1] === "rename") continue;
      findings.push({
        rule: "ARCH-11",
        file: file.path,
        line: file.text.slice(0, match.index).split("\n").length,
        message: `${match[1] ?? "a file"} call outside src/store/, src/identity/, src/workspaces/ and src/tools/ (A-09); only the stores, Identity's secret-key file, Workspaces' clones and Agent tools' worktree edits write files.`,
        fix: "save through the store interfaces (src/store/store.ts) and change worktrees through Workspaces (src/workspaces/) or Agent tools (src/tools/); Main may create folders only; only src/identity/ keeps its secret-key file.",
      });
    }
    if (!file.path.startsWith("src/sessions/")) continue;
    for (const { specifier, line } of importsOf(file.text)) {
      if (!FILE_MODULE.test(specifier)) continue;
      findings.push({
        rule: "ARCH-11",
        file: file.path,
        line,
        message: `Sessions imports "${specifier}" (A-09); it depends only on the SessionStore interface.`,
        fix: "reach saved sessions through the store passed to createSessions.",
      });
    }
  }
  return findings;
}

/** Written as patterns so this file does not match itself. */
const CHILD_PROCESS = /^(?:node:)?child_process$/;
const SHELL_LAUNCH = /(?<![\w$.])(exec|execSync|execFileSync|spawnSync|fork)\s*\(|\bshell\s*:\s*(?!false\b)[^,}\s]+/g;
const PROCESS_OWNERS = ["src/workspaces/", "src/devcontainer/"];
const DEVCONTAINER = "src/devcontainer/devcontainer.ts";
const PINNED_IMAGE = /node:24-alpine@sha256:[0-9a-f]{64}/;
const ARENA_CONSTANT = /c1-dc-|node:24-alpine/g;

/**
 * A-27/A-28: in production code only Workspaces (host git, C-12) and DevContainer (`docker
 * run`, C-14) start processes, and never through a shell or a blocking call (ARCH-14). The
 * dev container's arena constants, the `c1-dc-` prefix and the digest-pinned image, live only
 * in DevContainer, which pins the image by digest (ARCH-15, A-13).
 */
export function checkProcessOwnership(files: SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;
  for (const file of files) {
    if (!file.path.startsWith("src/")) continue;
    const owner = PROCESS_OWNERS.some((prefix) => file.path.startsWith(prefix));
    if (!owner) {
      for (const { specifier, line } of importsOf(file.text)) {
        if (!CHILD_PROCESS.test(specifier)) continue;
        findings.push({
          rule: "ARCH-14",
          file: file.path,
          line,
          message: `imports "${specifier}" outside src/workspaces/ and src/devcontainer/ (A-27, A-28).`,
          fix: "run git through Workspaces (src/workspaces/) and commands through DevContainer (src/devcontainer/).",
        });
      }
    }
    for (const match of file.text.matchAll(SHELL_LAUNCH)) {
      findings.push({
        rule: "ARCH-14",
        file: file.path,
        line: lineAt(file.text, match.index),
        message: `${match[1] ?? "a shell option"} starts a process through a shell or blocks the server (A-27, A-28).`,
        fix: "use spawn with an argument list and shell: false, inside src/workspaces/ or src/devcontainer/ only.",
      });
    }
    if (file.path.startsWith("src/devcontainer/")) continue;
    for (const match of file.text.matchAll(ARENA_CONSTANT)) {
      findings.push({
        rule: "ARCH-15",
        file: file.path,
        line: lineAt(file.text, match.index),
        message: `names the dev container's ${match[0] === "c1-dc-" ? "container prefix" : "image"} outside src/devcontainer/ (A-13, A-28).`,
        fix: "keep DEV_IMAGE and CONTAINER_PREFIX in src/devcontainer/devcontainer.ts and import them through DevContainer.",
      });
    }
  }
  const runner = files.find((f) => f.path === DEVCONTAINER);
  if (runner) {
    const unpinned = [...runner.text.matchAll(/(?<=["'`])node:24-alpine(?!@sha256:[0-9a-f]{64}["'`])/g)];
    if (!PINNED_IMAGE.test(runner.text) || !runner.text.includes('"c1-dc-"') || unpinned.length > 0) {
      findings.push({
        rule: "ARCH-15",
        file: DEVCONTAINER,
        line: unpinned[0] ? lineAt(runner.text, unpinned[0].index) : 1,
        message: "the dev container must run node:24-alpine only by its sha256 digest and name containers with the c1-dc- prefix (A-13, C-14).",
        fix: 'define DEV_IMAGE = "node:24-alpine@sha256:<digest from docker image inspect>" and CONTAINER_PREFIX = "c1-dc-", and use only them.',
      });
    }
  }
  return findings;
}

/** Written as patterns so this file does not match itself. */
const HOST_CREDENTIAL = [/\bgh\s+auth\s+token\b/g, /["'`]auth["'`]\s*,\s*["'`]token["'`]/g, /\bCOPILOT_GH_ACCOUNT/g];
const ADAPTER_FILE = "src/agent/copilot.ts";

/**
 * A-29: per-user GitHub and Copilot credentials come only from the product's own sign-in. No
 * product or operations code asks the host's gh login for a token (`gh auth token`, or `gh`
 * with "auth", "token" arguments) or reads COPILOT_GH_ACCOUNT_* variables (ARCH-17), and the
 * adapter turns off the SDK's logged-in-user fallback (`useLoggedInUser: false`).
 */
export function checkCredentialSources(files: SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;
  for (const file of files) {
    if (!file.path.startsWith("src/") && !file.path.startsWith("scripts/")) continue;
    for (const pattern of HOST_CREDENTIAL) {
      for (const match of file.text.matchAll(pattern)) {
        findings.push({
          rule: "ARCH-17",
          file: file.path,
          line: lineAt(file.text, match.index),
          message: `takes a credential from the host ("${match[0]}"), not from the product's sign-in (A-29).`,
          fix: "use the signed-in user's grant through Identity.tokenFor; never the host's gh login or COPILOT_GH_ACCOUNT_* variables.",
        });
      }
    }
  }
  const adapter = files.find((f) => f.path === ADAPTER_FILE);
  if (adapter && !/\buseLoggedInUser:\s*false\b/.test(adapter.text)) {
    findings.push({
      rule: "ARCH-17",
      file: ADAPTER_FILE,
      line: 1,
      message: "the SDK client may fall back to the host's logged-in user (A-29).",
      fix: "create every SDK client with useLoggedInUser: false and the signed-in user's token.",
    });
  }
  return findings;
}

/** Written as a pattern so this file does not match itself. */
const ADAPTER_CALL = /\bcreateCopilotAgent\(/g;

/** The argument text of the call starting at `open` (the index of its "("). */
function callArguments(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/**
 * A-08: offline and browser tests run the real adapter only over the scripted SDK, so no test
 * reaches the real Copilot client, its home or a default data folder.
 */
export function checkTestIsolation(files: SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    if (!/^test\/(offline|support|e2e)\//.test(file.path)) continue;
    for (const match of file.text.matchAll(ADAPTER_CALL)) {
      const at = match.index;
      const args = callArguments(file.text, at + match[0].length - 1);
      if (!/\bcreateClient\b/.test(args)) {
        findings.push({
          rule: "ARCH-10",
          file: file.path,
          line: file.text.slice(0, at).split("\n").length,
          message: "the real adapter is created without a scripted SDK client (A-08).",
          fix: "pass createClient from createScriptedSdk() and folders from testDataDir().",
        });
      }
    }
  }
  return findings;
}

/** The unquoted file and glob arguments of a script's `node --test` run. */
function testTargets(script: string): string[] {
  const args = script.match(/node --test\b(.*)$/)?.[1]?.match(/"[^"]+"|\S+/g) ?? [];
  return args.filter((arg) => !arg.startsWith("-")).map((arg) => arg.replaceAll('"', ""));
}

/** A-07/A-08: `npm test` type checks and discovers only offline tests; live and browser runs are separate. */
export function checkPackageScripts(text: string, file = "package.json"): Finding[] {
  const findings: Finding[] = [];
  let scripts: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    const value = typeof parsed === "object" && parsed !== null && "scripts" in parsed ? parsed.scripts : undefined;
    if (typeof value === "object" && value !== null) scripts = { ...value };
  } catch {
    return [{ rule: "ARCH-07", file, line: 1, message: "is not valid JSON.", fix: "keep package.json plain JSON." }];
  }
  const test = typeof scripts.test === "string" ? scripts.test : "";
  const line = lineOf(text, '"test":');
  if (!/(^|&&\s*)tsc --noEmit(\s|$)/.test(test)) {
    findings.push({
      rule: "ARCH-07",
      file,
      line,
      message: "the test script does not run tsc --noEmit (A-07).",
      fix: 'start it with "tsc --noEmit && ".',
    });
  }
  const targets = testTargets(test);
  if (targets.length === 0 || !targets.every((t) => t.startsWith("test/offline/"))) {
    findings.push({
      rule: "ARCH-07",
      file,
      line,
      message: "the test script must discover tests only under test/offline/ (A-08).",
      fix: 'run node --test "test/offline/**/*.test.ts".',
    });
  }
  if (/test\/(live|e2e)|playwright|smoke|remote/.test(test)) {
    findings.push({
      rule: "ARCH-07",
      file,
      line,
      message: "the test script reaches a live or browser entry point (A-08).",
      fix: "run those as node test/live/device.ts, npm run test:e2e and npm run test:remote.",
    });
  }
  for (const [name, value] of Object.entries(scripts)) {
    if (name === "standin" || name === "smoke:live" || (typeof value === "string" && /test\/standin\/|smoke-ubuntu|test\/live\/smoke/.test(value))) {
      findings.push({
        rule: "ARCH-07",
        file,
        line: lineOf(text, `"${name}"`),
        message: `script "${name}" would run the removed OAuth stand-in or old smoke (A-24, A-29).`,
        fix: "remove it; the live proof is node test/live/device.ts.",
      });
    }
  }
  const pgScript = scripts["test:pg"];
  const pgTargets = testTargets(typeof pgScript === "string" ? pgScript : "");
  if (pgScript !== undefined && (pgTargets.length === 0 || !pgTargets.every((t) => t.startsWith("test/pg/")))) {
    findings.push({
      rule: "ARCH-07",
      file,
      line: lineOf(text, '"test:pg"'),
      message: "test:pg must run the database tests from test/pg/ only (A-08).",
      fix: 'set "test:pg": "node --test --test-concurrency=1 \\"test/pg/**/*.test.ts\\"".',
    });
  }
  const remote = scripts["test:remote"];
  if (remote !== undefined && remote !== `node ${REMOTE_CHECK}`) {
    findings.push({
      rule: "ARCH-07",
      file,
      line: lineOf(text, '"test:remote"'),
      message: `test:remote must run only the remote check ${REMOTE_CHECK} (A-08).`,
      fix: `set "test:remote": "node ${REMOTE_CHECK}".`,
    });
  }
  const e2eTargets = testTargets(typeof scripts["test:e2e"] === "string" ? scripts["test:e2e"] : "");
  if (e2eTargets.length === 0 || !e2eTargets.every((t) => t.startsWith("test/e2e/"))) {
    findings.push({
      rule: "ARCH-07",
      file,
      line: lineOf(text, '"test:e2e"'),
      message: "test:e2e must run the browser tests from test/e2e/ only (A-08).",
      fix: 'set "test:e2e": "node --test --test-concurrency=1 \\"test/e2e/**/*.test.ts\\"".',
    });
  }
  return findings;
}

const PUBLIC_REGISTRY = "https://registry.npmjs.org/";

/** ARCH-13: every package in the lockfile resolves from the public npm registry, so npm ci works anywhere. */
export function checkLockfile(text: string, file = "package-lock.json"): Finding[] {
  let packages: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    const value = typeof parsed === "object" && parsed !== null && "packages" in parsed ? parsed.packages : undefined;
    if (typeof value === "object" && value !== null) packages = { ...value };
  } catch {
    return [{ rule: "ARCH-13", file, line: 1, message: "is not valid JSON.", fix: "regenerate it with npm install." }];
  }
  const findings: Finding[] = [];
  const lines = text.split("\n");
  for (const [name, entry] of Object.entries(packages)) {
    const resolved = typeof entry === "object" && entry !== null && "resolved" in entry ? entry.resolved : undefined;
    if (resolved === undefined || (typeof resolved === "string" && resolved.startsWith(PUBLIC_REGISTRY))) continue;
    const start = lines.findIndex((l) => l.includes(`${JSON.stringify(name)}: {`));
    const offset = lines.slice(Math.max(start, 0)).findIndex((l) => l.includes('"resolved":'));
    findings.push({
      rule: "ARCH-13",
      file,
      line: start < 0 || offset < 0 ? 1 : start + offset + 1,
      message: `${name} does not resolve from ${PUBLIC_REGISTRY}.`,
      fix: `rewrite its "resolved" prefix to ${PUBLIC_REGISTRY} (the integrity stays the same).`,
    });
  }
  return findings;
}

/** Every .ts file under src/, test/ and scripts/ of the repository. */
export function loadSourceFiles(root: string): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) {
        files.push({ path: relative(root, full).split(sep).join("/"), text: readFileSync(full, "utf8") });
      }
    }
  };
  walk(join(root, "src"));
  walk(join(root, "test"));
  walk(join(root, "scripts"));
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
