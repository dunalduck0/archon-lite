// Structural checks for A-06 (imports follow the component diagram), A-07 (no build step)
// and A-08 (offline tests). Pure functions over file text so fixtures can prove each rule.
import { readdirSync, readFileSync } from "node:fs";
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

type Component = "main" | "web" | "sessions" | "agent-interface" | "adapter";

/** C-01..C-04 of the design's component diagram. */
function componentOf(path: string): Component | undefined {
  if (path === "src/main.ts") return "main";
  if (path.startsWith("src/web/")) return "web";
  if (path.startsWith("src/sessions/")) return "sessions";
  if (path === "src/agent/agent.ts") return "agent-interface";
  if (path === ADAPTER) return "adapter";
  return undefined;
}

const ALLOWED: Record<Component, readonly Component[]> = {
  main: ["web", "sessions", "agent-interface", "adapter"],
  web: ["sessions"],
  sessions: ["agent-interface"],
  adapter: ["agent-interface"],
  "agent-interface": [],
};

export interface ImportRef {
  specifier: string;
  line: number;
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

/** A-06, A-07 import rules and A-08 offline separation over source and test files. */
export function checkImports(files: SourceFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const inSrc = file.path.startsWith("src/");
    const offline = file.path.startsWith("test/offline/") || file.path.startsWith("test/support/");
    const from = componentOf(file.path);
    if (inSrc && from === undefined) {
      findings.push({
        rule: "ARCH-05",
        file: file.path,
        line: 1,
        message: "source file is outside the component diagram.",
        fix: "place it under src/web/ or src/sessions/, or in the Main or SDK adapter files the design names.",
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
          }
        }
        if (offline && /^test\/(live|e2e)\//.test(target)) {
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
      if (specifier === SDK || specifier.startsWith(`${SDK}/`)) {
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

/** A-07: the type check accepts only erasable syntax and `.ts` imports and emits nothing. */
export function checkTsconfig(text: string, file = "tsconfig.json"): Finding[] {
  let options: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    const compilerOptions =
      typeof parsed === "object" && parsed !== null && "compilerOptions" in parsed ? parsed.compilerOptions : undefined;
    if (typeof compilerOptions === "object" && compilerOptions !== null) options = { ...compilerOptions };
  } catch {
    return [{ rule: "ARCH-06", file, line: 1, message: "is not valid JSON.", fix: "keep tsconfig.json plain JSON." }];
  }
  return REQUIRED_COMPILER_OPTIONS.filter((name) => options[name] !== true).map((name) => ({
    rule: "ARCH-06",
    file,
    line: lineOf(text, `"${name}"`, lineOf(text, '"compilerOptions"')),
    message: `compilerOptions.${name} must be true (A-07).`,
    fix: `set "${name}": true.`,
  }));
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
  if (/test\/(live|e2e)|playwright|smoke/.test(test)) {
    findings.push({
      rule: "ARCH-07",
      file,
      line,
      message: "the test script reaches a live or browser entry point (A-08).",
      fix: "run those as npm run smoke:live and npm run test:e2e.",
    });
  }
  const smoke = typeof scripts["smoke:live"] === "string" ? scripts["smoke:live"] : "";
  if (!/\btest\/live\//.test(smoke)) {
    findings.push({
      rule: "ARCH-07",
      file,
      line: lineOf(text, '"smoke:live"'),
      message: "smoke:live must run the live check from test/live/ (A-08).",
      fix: 'set "smoke:live": "node test/live/smoke.ts".',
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

/** Every .ts file under src/ and test/ of the repository. */
export function loadSourceFiles(root: string): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (dir: string) => {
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
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
