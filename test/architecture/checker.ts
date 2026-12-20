import fs from "node:fs";
import path from "node:path";

export type ArchitectureRuleId =
  | "A-01-EDGE"
  | "A-01-CYCLE"
  | "A-01-DB-BOUNDARY"
  | "A-01-NO-STANDIN"
  | "A-02-MANIFEST"
  | "A-02-IMPORT"
  | "A-04-SDK-BOUNDARY"
  | "A-04-USE-LOGGED-IN-USER";

export interface ArchitectureViolation {
  readonly ruleId: ArchitectureRuleId;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly remediation: string;
}

type ComponentName =
  | "web"
  | "identity"
  | "sessions"
  | "copilot-adapter"
  | "memory"
  | "agent-tools"
  | "github"
  | "redaction"
  | "entrypoint"
  | "other";

const ALLOWED_EDGES: Record<ComponentName, ReadonlySet<ComponentName>> = {
  entrypoint: new Set([
    "web",
    "identity",
    "sessions",
    "copilot-adapter",
    "memory",
    "agent-tools",
    "github",
    "redaction",
    "entrypoint",
  ]),
  web: new Set(["web", "identity", "sessions", "redaction"]),
  sessions: new Set(["sessions", "identity", "copilot-adapter", "github", "redaction"]),
  identity: new Set(["identity"]),
  "copilot-adapter": new Set(["copilot-adapter", "redaction"]),
  memory: new Set(["memory", "redaction"]),
  "agent-tools": new Set(["agent-tools", "sessions", "memory", "github", "redaction"]),
  github: new Set(["github", "redaction"]),
  redaction: new Set(["redaction"]),
  other: new Set([
    "web",
    "identity",
    "sessions",
    "copilot-adapter",
    "memory",
    "agent-tools",
    "github",
    "redaction",
    "entrypoint",
    "other",
  ]),
};

const POSTGRES_DRIVER_PATTERNS: readonly RegExp[] = [
  /^pg(\/|$)/,
  /^pg-pool(\/|$)/,
  /^pg-native(\/|$)/,
  /^postgres(\/|$)/,
];

function isPostgresDriverImport(specifier: string): boolean {
  return POSTGRES_DRIVER_PATTERNS.some((pattern) => pattern.test(specifier));
}

const FORBIDDEN_PACKAGE_PATTERNS: readonly RegExp[] = [
  /^@archon(\/|$)/i,
  /^archon($|[-_/])/i,
  /^@azure(\/|$)/i,
  /^azure($|[-_/])/i,
  /^@azure-rest(\/|$)/i,
  /^msal($|[-_/])/i,
];

function isForbiddenPackage(specifier: string): boolean {
  return FORBIDDEN_PACKAGE_PATTERNS.some((pattern) => pattern.test(specifier));
}

function classifyComponent(srcRoot: string, filePath: string): ComponentName {
  const rel = path.relative(srcRoot, filePath).replace(/\\/g, "/");
  if (!rel.includes("/") && rel.endsWith(".ts")) {
    return "entrypoint";
  }
  const firstSegment = rel.split("/")[0];
  if (
    firstSegment === "web" ||
    firstSegment === "identity" ||
    firstSegment === "sessions" ||
    firstSegment === "copilot-adapter" ||
    firstSegment === "memory" ||
    firstSegment === "agent-tools" ||
    firstSegment === "github" ||
    firstSegment === "redaction"
  ) {
    return firstSegment;
  }
  return "other";
}

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(?:ts|mts|js|mjs)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      results.push(full);
    }
  }
  return results.sort();
}

function resolveRelativeImport(fromFile: string, specifier: string): string | undefined {
  const baseDir = path.dirname(fromFile);
  const rawTarget = path.resolve(baseDir, specifier);
  const candidates = [
    rawTarget,
    `${rawTarget}.ts`,
    `${rawTarget}.mts`,
    rawTarget.replace(/\.js$/, ".ts"),
    path.join(rawTarget, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Replaces JS/TS single-line and block comments with spaces while keeping newlines
 * so character offsets map to exact 1-based line numbers.
 */
function stripCommentsPreservingLines(source: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (quote !== null) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < source.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === "\n") {
      line += 1;
    }
  }
  return line;
}

interface ExtractedImport {
  readonly specifier: string;
  readonly line: number;
}

function extractImports(strippedSource: string): ExtractedImport[] {
  const imports: ExtractedImport[] = [];
  const patterns: readonly RegExp[] = [
    /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(strippedSource)) !== null) {
      const specifier = match[1];
      if (specifier !== undefined) {
        imports.push({
          specifier,
          line: lineNumberAt(strippedSource, match.index),
        });
      }
    }
  }

  return imports;
}

function checkManifest(rootDir: string, violations: ArchitectureViolation[]): void {
  const manifestPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(manifestPath)) {
    return;
  }
  const raw = fs.readFileSync(manifestPath, "utf8");
  const lines = raw.split(/\r?\n/);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }

  const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  for (const section of sections) {
    const deps = parsed[section];
    if (!deps || typeof deps !== "object") {
      continue;
    }
    for (const pkgName of Object.keys(deps as Record<string, unknown>)) {
      if (isForbiddenPackage(pkgName)) {
        const lineIndex = lines.findIndex((l) => l.includes(`"${pkgName}"`));
        violations.push({
          ruleId: "A-02-MANIFEST",
          file: "package.json",
          line: lineIndex >= 0 ? lineIndex + 1 : 1,
          message: `Forbidden Archon or Azure dependency "${pkgName}" found in ${section}.`,
          remediation: `Remove "${pkgName}" from package.json; Archon-Lite v0.1 forbids Archon and Azure dependencies (A-02).`,
        });
      }
    }
  }
}

function extractBalancedParens(source: string, openParenIndex: number): string {
  let depth = 0;
  for (let i = openParenIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openParenIndex + 1, i);
      }
    }
  }
  return source.slice(openParenIndex + 1);
}

function checkCopilotClientOptions(
  strippedSource: string,
  relFile: string,
  violations: ArchitectureViolation[],
): void {
  const pattern = /\bnew\s+CopilotClient\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(strippedSource)) !== null) {
    const openParenIndex = strippedSource.indexOf("(", match.index);
    const argsText = extractBalancedParens(strippedSource, openParenIndex);
    const hasExplicitFalse = /\buseLoggedInUser\s*:\s*false\b/.test(argsText);
    if (!hasExplicitFalse) {
      violations.push({
        ruleId: "A-04-USE-LOGGED-IN-USER",
        file: relFile,
        line: lineNumberAt(strippedSource, match.index),
        message: "CopilotClient must explicitly set useLoggedInUser: false.",
        remediation:
          "Pass { useLoggedInUser: false } to new CopilotClient(...) so live SDK calls never fall back to host login (A-04).",
      });
    }
  }
}

function detectCycles(
  graph: Map<string, Array<{ target: string; line: number }>>,
  rootDir: string,
  violations: ArchitectureViolation[],
): void {
  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();

  function dfs(node: string): void {
    state.set(node, "visiting");
    stack.push(node);

    for (const edge of graph.get(node) ?? []) {
      const targetState = state.get(edge.target);
      if (targetState === "visiting") {
        const cycleStart = stack.indexOf(edge.target);
        const cycleNodes = [...stack.slice(cycleStart), edge.target].map((f) =>
          path.relative(rootDir, f).replace(/\\/g, "/"),
        );
        const cycleKey = cycleNodes.join(" -> ");
        if (!reportedCycles.has(cycleKey)) {
          reportedCycles.add(cycleKey);
          violations.push({
            ruleId: "A-01-CYCLE",
            file: path.relative(rootDir, node).replace(/\\/g, "/"),
            line: edge.line,
            message: `Circular import detected: ${cycleKey}.`,
            remediation:
              "Break the circular dependency by extracting shared types or reversing the import to match web -> sessions -> copilot-adapter (A-01).",
          });
        }
      } else if (targetState === undefined) {
        dfs(edge.target);
      }
    }

    stack.pop();
    state.set(node, "visited");
  }

  for (const node of graph.keys()) {
    if (state.get(node) === undefined) {
      dfs(node);
    }
  }
}

export function checkArchitecture(rootDir: string): ArchitectureViolation[] {
  const violations: ArchitectureViolation[] = [];
  checkManifest(rootDir, violations);

  const srcRoot = path.join(rootDir, "src");
  const files = collectSourceFiles(srcRoot);
  const graph = new Map<string, Array<{ target: string; line: number }>>();

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, "utf8");
    const stripped = stripCommentsPreservingLines(content);
    const relFile = path.relative(rootDir, filePath).replace(/\\/g, "/");
    const fromComponent = classifyComponent(srcRoot, filePath);
    const imports = extractImports(stripped);
    const edges: Array<{ target: string; line: number }> = [];

    for (const imp of imports) {
      if (isForbiddenPackage(imp.specifier)) {
        violations.push({
          ruleId: "A-02-IMPORT",
          file: relFile,
          line: imp.line,
          message: `Forbidden Archon or Azure import "${imp.specifier}".`,
          remediation:
            "Remove Archon and Azure imports; Archon-Lite v0.1 must stay free of Archon/Azure dependencies (A-02).",
        });
      }

      if (
        (imp.specifier === "@github/copilot-sdk" ||
          imp.specifier.startsWith("@github/copilot-sdk/")) &&
        fromComponent !== "copilot-adapter"
      ) {
        violations.push({
          ruleId: "A-04-SDK-BOUNDARY",
          file: relFile,
          line: imp.line,
          message: `Direct import of "${imp.specifier}" is forbidden outside src/copilot-adapter/.`,
          remediation:
            "Import the C-03 adapter interface from src/copilot-adapter/ instead of importing @github/copilot-sdk directly (A-04).",
        });
      }

      if (
        isPostgresDriverImport(imp.specifier) &&
        fromComponent !== "identity" &&
        fromComponent !== "sessions" &&
        fromComponent !== "memory"
      ) {
        violations.push({
          ruleId: "A-01-DB-BOUNDARY",
          file: relFile,
          line: imp.line,
          message: `Direct PostgreSQL driver import "${imp.specifier}" is forbidden in "${fromComponent}".`,
          remediation:
            "Only src/identity/ (C-04), src/sessions/ (C-02), and src/memory/ (C-05) may import PostgreSQL drivers or query PostgreSQL (A-01).",
        });
      }

      if (fromComponent === "redaction" && !imp.specifier.startsWith(".")) {
        violations.push({
          ruleId: "A-01-EDGE",
          file: relFile,
          line: imp.line,
          message: `Zero-dependency leaf component "redaction" must not import external module "${imp.specifier}".`,
          remediation:
            "Keep src/redaction/ (C-07) a zero-dependency leaf module with no external or cross-component imports (A-01).",
        });
      }

      if (imp.specifier.startsWith(".")) {
        const resolved = resolveRelativeImport(filePath, imp.specifier);
        if (resolved !== undefined) {
          edges.push({ target: resolved, line: imp.line });
          const toComponent = classifyComponent(srcRoot, resolved);
          if (!ALLOWED_EDGES[fromComponent].has(toComponent)) {
            violations.push({
              ruleId: "A-01-EDGE",
              file: relFile,
              line: imp.line,
              message: `Forbidden component dependency: "${fromComponent}" must not import "${toComponent}" (${imp.specifier}).`,
              remediation:
                "Keep dependencies strictly aligned with the A-01 diagram: web -> identity/sessions/redaction, sessions -> identity/copilot-adapter/github/redaction, memory -> redaction, agent-tools -> sessions/memory/github/redaction, copilot-adapter -> redaction, github -> redaction, with identity and redaction as leaves (A-01).",
            });
          }
        }
      }
    }

    graph.set(filePath, edges);

    if (fromComponent === "copilot-adapter") {
      checkCopilotClientOptions(stripped, relFile, violations);
    }

    const standinMatch = stripped.match(
      /\/auth\/standin|\/standin\/github\/pr-state|createStandinDevContainerRunner|createMemoryIdentityBackend|createMemoryMemoryBackend|createMemoryGitHubBackend|createPostgresGitHubBackend/,
    );
    if (standinMatch) {
      violations.push({
        ruleId: "A-01-NO-STANDIN",
        file: relFile,
        line: 1,
        message: `Test stand-in or in-memory DB symbol "${standinMatch[0]}" is forbidden in production src/.`,
        remediation:
          "Keep all test stand-ins, fake routes, and in-memory DB backends exclusively under test/helpers/.",
      });
    }
  }

  detectCycles(graph, rootDir, violations);
  return violations;
}
