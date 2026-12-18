import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import YAML, { LineCounter } from 'yaml';

export type ArchRuleId =
  | 'A-01'
  | 'A-02'
  | 'A-03'
  | 'A-04'
  | 'A-05'
  | 'A-06'
  | 'A-07'
  | 'A-08'
  | 'A-09'
  | 'A-10'
  | 'A-11'
  | 'A-12';

export interface ArchViolation {
  ruleId: ArchRuleId;
  file: string;
  line: number;
  message: string;
  remediation: string;
}

export function formatViolation(v: ArchViolation): string {
  return `[${v.ruleId}] ${v.file}:${v.line} — ${v.message}\n  Remediation: ${v.remediation}`;
}

// In contract ID order (C-01 .. C-11).
const COMPONENT_NAMES: Record<string, string> = {
  shared: 'shared-kernel',
  storage: 'storage-core',
  auth: 'auth-principal',
  sandbox: 'sandbox-broker',
  search: 'shared-search',
  orchestrator: 'agent-orchestrator',
  'pr-clock': 'pr-clock',
  memory: 'memory',
  web: 'http-web-api',
  app: 'daemon-app',
  session: 'session',
};

const COMPONENT_LAYERS: Record<string, number> = {
  shared: 0,
  storage: 1,
  auth: 2,
  sandbox: 3,
  search: 3,
  orchestrator: 3,
  'pr-clock': 3,
  memory: 3,
  session: 3,
  web: 4,
  app: 4,
};

// Sole import policy. The design diagram and caller table are checked views.
export const ALLOWED_EDGES: Readonly<Record<string, ReadonlySet<string>>> = {
  app: new Set([
    'web',
    'memory',
    'session',
    'pr-clock',
    'orchestrator',
    'search',
    'sandbox',
    'auth',
    'storage',
    'shared',
  ]),
  web: new Set(['pr-clock', 'orchestrator', 'search', 'session', 'shared']),
  memory: new Set(['shared']),
  session: new Set(['shared']),
  'pr-clock': new Set(['orchestrator', 'auth', 'shared']),
  orchestrator: new Set(['session', 'memory', 'search', 'sandbox', 'auth', 'shared']),
  search: new Set(['auth', 'shared']),
  sandbox: new Set(['auth', 'shared']),
  auth: new Set(['storage', 'shared']),
  storage: new Set(['shared']),
  shared: new Set([]),
};

const INJECTED_PORTS: Record<string, string> = {
  web: 'AuthWebPort',
  sandbox: 'BrokerStorePort',
  search: 'SearchStorePort',
  memory: 'MemoryStorePort',
  session: 'SessionStorePort',
  'pr-clock': 'PrClockStorePort',
};

const permissions = Object.entries(ALLOWED_EDGES).flatMap(([from, targets]) =>
  [...targets].map(to => ({ from, to })));
const matrix = `${permissions.length}-edge matrix`;
const designPath = 'docs/design-docs/design.md';

function checkMirrors(text: string, violations: ArchViolation[]): void {
  const lines = text.split(/\r?\n/);
  const names = Object.entries(COMPONENT_NAMES);
  const nodes = new Set(names.map(([dir, name]) => `L${COMPONENT_LAYERS[dir]}:${name}`));
  const arrows = new Set(permissions.map(({ from, to }) => `${COMPONENT_NAMES[from]} --> ${COMPONENT_NAMES[to]}`));
  const rows = new Map(names.map(([dir, name], i) => [
    `\`C-${String(i + 1).padStart(2, '0')}\``, { dir, name },
  ]));
  const report = (mirror: 'diagram' | 'table', line: number, issue: string) => violations.push({
    ruleId: 'A-01', file: designPath, line,
    message: `Component ${mirror} drift: ${issue}.`,
    remediation: `Restore the ${mirror} from the component map and ${matrix}; use each declaration exactly once.`,
  });
  const diagram = lines.indexOf('```mermaid');
  if (lines.lastIndexOf('```mermaid') !== diagram) report('diagram', lines.lastIndexOf('```mermaid') + 1, 'duplicate diagram');
  const table = lines.findIndex(line => line.startsWith('| Contract ID |'));
  let layer = '';
  const layers = new Set(Object.values(COMPONENT_LAYERS).map(n => `L${n}`));
  if (diagram >= 0) {
    for (let i = diagram + 1; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (line === '```') break;
      if (!line || line === 'flowchart TD') continue;
      const group = /^subgraph (L\d+)$/.exec(line);
      const node = /^([\w-]+)\["\1"\]$/.exec(line);
      if (group && !layer && layers.delete(group[1]!)) layer = group[1]!;
      else if (line === 'end' && layer) layer = '';
      else if (node && nodes.delete(`${layer}:${node[1]}`)) continue;
      else if (!layer && arrows.delete(line.replace(/\s+/g, ' '))) continue;
      else report('diagram', i + 1, 'unknown, misplaced or duplicate node, layer or arrow');
    }
  }
  if (layer || nodes.size || arrows.size || layers.size) {
    report('diagram', Math.max(1, diagram + 1), `missing or unclosed ${[...nodes, ...arrows, ...layers, layer].filter(Boolean).join(', ')}`);
  }
  if (table >= 0) {
    for (let i = table + 2; i < lines.length && !lines[i]!.startsWith('#'); i++) {
      if (!lines[i]!.trim()) continue;
      const [, id = '', component, owner, callers] = lines[i]!.split('|').map(s => s.trim());
      const row = rows.get(id);
      if (!row || !rows.delete(id) || component !== `\`${row.name}\`` || owner !== `\`src/${row.dir}/index.ts\``) {
        report('table', i + 1, 'unknown, duplicate or mismatched contract, alias or owning barrel');
        continue;
      }
      const expected = permissions.filter(edge => edge.to === row.dir).map(edge => `\`${COMPONENT_NAMES[edge.from]}\``);
      const actual = callers === 'None' ? [] : callers?.split(/\s*,\s*/) ?? [''];
      if (actual.sort().join('|') !== expected.sort().join('|')) {
        report('table', i + 1, `expected callers of ${row.name}: ${expected.join(', ') || 'None'}`);
      }
    }
  }
  if (rows.size) report('table', Math.max(1, table + 1), `missing ${[...rows.keys()].join(', ')}`);
}

interface ImportEdge {
  from: string;
  to: string;
  file: string;
  line: number;
}

// Detect cycles independently of whether any particular edge is permitted.
function checkCycles(edges: ImportEdge[], violations: ArchViolation[]): void {
  const graph = new Map<string, Set<string>>();
  for (const { from, to } of edges) {
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from)!.add(to);
  }
  for (const { from, to, file, line } of edges) {
    const reachable = new Set([to]);
    for (const dir of reachable) {
      for (const next of graph.get(dir) ?? []) reachable.add(next);
    }
    if (reachable.has(from)) violations.push({
      ruleId: 'A-01', file, line, message: `Dependency cycle through ${from} -> ${to}.`,
      remediation: `Break the cycle; retain an acyclic ${matrix} using injected ports.`,
    });
  }
}

const FORBIDDEN_PACKAGE_PREFIXES = [
  '@azure/',
  '@kubernetes/',
  '@aws-sdk/',
  '@google-cloud/',
  'azure-',
];

const FORBIDDEN_PACKAGES = new Set([
  '@kubernetes/client-node',
  'kubernetes-client',
  'k8s',
  'aws-sdk',
  'msal',
  'applicationinsights',
  'better-sqlite3',
  'sqlite3',
  'node-sqlite3',
  'libpg-query',
  'pg-native',
]);

const K8S_KINDS = new Set([
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'Pod',
  'Service',
  'Ingress',
  'ConfigMap',
  'Secret',
  'PersistentVolumeClaim',
  'Job',
  'CronJob',
  'Namespace',
  'ServiceAccount',
  'Role',
  'ClusterRole',
  'RoleBinding',
  'ClusterRoleBinding',
  'NetworkPolicy',
  'HelmRelease',
  'Kustomization',
]);

const LEGACY_ARCHON_DOMAINS = new Set([
  'project',
  'projects',
  'team',
  'teams',
  'arc',
  'arcs',
  'flint',
  'mnemos',
  'paper-analysis',
  'paper_analysis',
  'voice',
  'meetings',
  'meeting',
  'triggers',
  'trigger',
  'apps',
  'showcase',
  'notebooks',
  'notebook',
  'videos',
  'video',
  'datasets',
  'dataset',
]);

const ALLOWED_PG_IMAGE_REPOS = new Set([
  'pgvector/pgvector',
  'ghcr.io/dunalduck0/archon-lite/pgvector',
]);
const PG16_DIGEST_REGEX =
  /^ghcr\.io\/dunalduck0\/archon-lite\/pgvector:pg16@sha256:[a-f0-9]{64}$/;
const PGVECTOR_IMAGE_REF_REGEX =
  /(?:^|[\s"'`])(?:[a-z0-9.-]+\/)*[a-z0-9._-]+\/pgvector(?::[^\s"'`@]+)?(?:@sha256:[a-f0-9]+)?(?:$|[\s"'`])/i;
const PURE_ENV_VAR_REGEX =
  /^\$\{[A-Za-z_][A-Za-z0-9_]*(?::\?[^}]*)?\}$|^\$[A-Za-z_][A-Za-z0-9_]*$/;
const SENSITIVE_DB_ENV_KEY_REGEX =
  /^(POSTGRES_PASSWORD|PGPASSWORD|DATABASE_URL|ARCHON_.*_PASSWORD|DB_PASSWORD)$/i;
const FORBIDDEN_CONTAINER_FLAGS = new Set([
  '--privileged',
  '--pid=host',
  '--network=host',
  '--net=host',
  '--userns=host',
  '--publish',
  '--publish-all',
]);

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage']);

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function walkFiles(rootDir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) {
    return results;
  }

  function visit(currentDir: string, depth: number): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (depth === 0 && IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        results.push(toPosix(path.relative(rootDir, fullPath)));
      } else if (entry.isDirectory()) {
        visit(fullPath, depth + 1);
      } else if (entry.isFile()) {
        results.push(toPosix(path.relative(rootDir, fullPath)));
      }
    }
  }

  visit(rootDir, 0);
  results.sort();
  return results;
}

function getLineNumber(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function findLineInText(text: string, needle: string): number {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.includes(needle)) {
      return i + 1;
    }
  }
  return 1;
}

function isForbiddenPackage(specifier: string): boolean {
  if (FORBIDDEN_PACKAGES.has(specifier)) {
    return true;
  }
  return FORBIDDEN_PACKAGE_PREFIXES.some((prefix) => specifier.startsWith(prefix));
}

function getForbiddenPackageRemediation(specifier: string): string {
  if (specifier.startsWith('@azure/') || specifier.startsWith('azure-') || specifier === 'msal' || specifier === 'applicationinsights') {
    return 'Remove Azure/cloud SDK dependency; Archon-Lite v1 uses plain Node.js 24 `fetch` + `SecretKeyProvider`/`LoadCredential` with zero cloud SDKs.';
  }
  if (specifier.startsWith('@kubernetes/') || specifier === 'kubernetes-client' || specifier === 'k8s') {
    return 'Remove Kubernetes/AKS SDK dependency; Archon-Lite v1 uses native Linux Docker Engine via `DockerWorkspaceRuntime`.';
  }
  return 'Remove native C/C++ or cloud dependency; Archon-Lite v1 uses pure-JS `pg`, Node.js 24 TypeScript, and plain `fetch`.';
}

function isPgPackage(specifier: string): boolean {
  return (
    specifier === 'pg' ||
    specifier.startsWith('pg/') ||
    specifier === 'pg-pool' ||
    specifier === 'pg-protocol'
  );
}

function isCopilotSdkPackage(specifier: string): boolean {
  return (
    specifier === '@github/copilot-sdk' ||
    specifier.startsWith('@github/copilot-sdk/')
  );
}

interface ExtractedImport {
  specifier: string;
  node: ts.Node;
  line: number;
}

function extractImports(sourceFile: ts.SourceFile): ExtractedImport[] {
  const imports: ExtractedImport[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        node,
        line: getLineNumber(sourceFile, node),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        node,
        line: getLineNumber(sourceFile, node),
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      imports.push({
        specifier: node.moduleReference.expression.text,
        node,
        line: getLineNumber(sourceFile, node),
      });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      imports.push({
        specifier: node.argument.literal.text,
        node,
        line: getLineNumber(sourceFile, node),
      });
    } else if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        imports.push({
          specifier: node.arguments[0]!.text,
          node,
          line: getLineNumber(sourceFile, node),
        });
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length >= 1 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        imports.push({
          specifier: node.arguments[0]!.text,
          node,
          line: getLineNumber(sourceFile, node),
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function findObjectProperty(
  obj: ts.ObjectLiteralExpression,
  propName: string,
): ts.ObjectLiteralElementLike | undefined {
  for (const prop of obj.properties) {
    if (
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
      getPropertyNameText(prop.name) === propName
    ) {
      return prop;
    }
  }
  return undefined;
}

function isInsideForbiddenConstantOrError(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isVariableDeclaration(current) &&
      ts.isIdentifier(current.name) &&
      /^(FORBIDDEN|DISALLOWED|BLOCKED|BANNED)_/i.test(current.name.text)
    ) {
      return true;
    }
    if (
      ts.isNewExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text.endsWith('Error')
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function checkPackageJson(
  rootDir: string,
  violations: ArchViolation[],
): void {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return;
  }
  const raw = fs.readFileSync(pkgPath, 'utf8');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }

  const depFields = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ] as const;

  for (const field of depFields) {
    const deps = parsed[field];
    if (!deps || typeof deps !== 'object') {
      continue;
    }
    for (const depName of Object.keys(deps as Record<string, unknown>)) {
      if (depName === '@github/copilot-sdk' && Reflect.get(deps, depName) !== '1.0.34') {
        violations.push({
          ruleId: 'A-02', file: 'package.json', line: findLineInText(raw, `"${depName}"`),
          message: 'SDK version differs from the capability probe.',
          remediation: 'Pin @github/copilot-sdk exactly to 1.0.34.',
        });
      }
      if (/mcp|genai-toolbox/i.test(depName) || (field === 'dependencies' && depName === 'yaml')) {
        rejectTool(violations, 'package.json', findLineInText(raw, `"${depName}"`));
      }
      if (isForbiddenPackage(depName)) {
        violations.push({
          ruleId: 'A-02',
          file: 'package.json',
          line: findLineInText(raw, `"${depName}"`),
          message: `Forbidden package "${depName}" declared in package.json (${field}).`,
          remediation: getForbiddenPackageRemediation(depName),
        });
      }
    }
  }
}

function writableSocketMode(command: string): boolean {
  const mode = /(?:^chmod\s+(?:-\S*\s+)*|(?:^|\s)(?:-[a-zA-Z]*m\s*|--mode[=\s]+))["']?([^\s"']+)/.exec(command)?.[1];
  if (!mode) return false;
  if (/^0*[0-7]{3,4}$/.test(mode)) return (Number.parseInt(mode, 8) & 0o022) !== 0;
  return mode.split(',').some(clause => {
    const [, who, operations] = /^([ugoa]*)(.*)$/.exec(clause)!;
    return (!who || /[goa]/.test(who)) && /[+=][rwxXstugo]*[wu]/.test(operations!);
  });
}

function rejectDatabase(violations: ArchViolation[], file: string, line: number): void {
  violations.push({
    ruleId: 'A-05', file, line,
    message: 'Invalid PostgreSQL endpoint, secret, socket ACL or ordered login policy.',
    remediation: 'Use native socket-only PostgreSQL, explicit absolute PGHOST, restricted group/mode and exact archon_local peer rules. Only docker-compose.test.yml may publish 127.0.0.1:0:5432.',
  });
}

const peerMaps = [
  ['archon-lite', 'archon_app'],
  ['archon-migrator', 'archon_migrator'],
  ['archon-admin', 'archon_admin'],
] as const;

interface RepositoryPolicy {
  configRead: boolean;
  socketDirectory?: string;
  imports: ImportEdge[];
  retired: ReadonlySet<Transition>;
}

function postgresSetting(line: string) {
  const match = /^(\w+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
  if (!match) return undefined;
  const raw = match[2]!;
  return { key: match[1]!.toLowerCase(), raw, arg: raw.replace(/^'(.*)'$/, '$1') };
}

function checkPeerPolicy(
  file: string, text: string, violations: ArchViolation[], policy: RepositoryPolicy,
): void {
  const lines = text.split(/\r?\n/).map((raw, i) => ({
    value: raw.split('#', 1)[0]!.trim(), line: i + 1,
  })).filter(entry => entry.value);
  const name = path.basename(file);
  if (name === 'pg_hba.conf' || name === 'pg_ident.conf') {
    const expected = name === 'pg_hba.conf'
      ? [...peerMaps.map(([, role]) => `local archon_lite ${role} peer map=archon_local`), 'local all all reject']
      : peerMaps.map(([os, role]) => `archon_local ${os} ${role}`);
    for (let i = 0; i < Math.max(lines.length, expected.length); i++) {
      if (lines[i]?.value.replace(/\s+/g, ' ') !== expected[i]) {
        rejectDatabase(violations, file, lines[i]?.line ?? lines.at(-1)?.line ?? 1);
      }
    }
    return;
  }
  const required = new Set(['listen_addresses', 'unix_socket_directories', 'unix_socket_group', 'unix_socket_permissions']);
  const socketPath = /^(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]+)+$/;
  if (name === 'postgres.env' && (lines.length !== 1 || !/^PGHOST=\/[A-Za-z0-9._/-]+\r?\n?$/.test(text))) {
    rejectDatabase(violations, file, lines[1]?.line ?? 1);
  }
  let hostConfigured = false;
  for (const { value, line } of lines) {
    if (/\bmigrate\b/.test(value)) {
      const expected = value.endsWith('migrate --bootstrap') ? 'archon-admin' : 'archon-migrator';
      if (!value.startsWith(`sudo -u ${expected} `) || !/\bindex\.js migrate(?: --bootstrap)?$/.test(value)) {
        violations.push({
          ruleId: 'A-05', file, line, message: 'Misplaced schema command.',
          remediation: `Run only offline as the ${expected} peer; reserve --bootstrap for archon-admin.`,
        });
      }
    }
    if (file.startsWith('deploy/postgres/') && /^(?:install|chmod|chown)\s/.test(value) &&
        (/\barchon-lite\b/.test(value) || writableSocketMode(value))) {
      rejectDatabase(violations, file, line);
    }
    const setting = postgresSetting(value);
    const key = setting?.key;
    const arg = setting?.arg;
    if (key) required.delete(key);
    for (const host of value.matchAll(/\bPGHOST\s*[:=]\s*["']?([^"'\s]*)/gi)) {
      hostConfigured = true;
      if (!socketPath.test(host[1]!) || (policy.socketDirectory && host[1] !== policy.socketDirectory)) {
        rejectDatabase(violations, file, line);
      }
    }
    if ((key === 'listen_addresses' && setting?.raw !== "''") ||
        (key === 'unix_socket_directories' && !socketPath.test(arg ?? '')) ||
        (key === 'unix_socket_group' && !/^[a-z_][\w-]*$/i.test(arg ?? '')) ||
        (key === 'unix_socket_permissions' && !/^0[67][67]0$/.test(arg ?? '')) ||
        (file.startsWith('deploy/postgres/') && name.endsWith('.conf') && /^(?:include|hba_file|ident_file)/i.test(value)) ||
        /\bARCHON_\w*_PASSWORD\b/i.test(value) ||
        /\b(?:PG(?:USER|HOSTADDR|SSL\w*|PASSWORD|PASSFILE|PORT|SERVICE\w*|OPTIONS)|ARCHON_PG_BIND_IP|DATABASE_URL|POSTGRES_PASSWORD|DB_PASSWORD)\b|postgres(?:ql)?:\/\//i.test(value)) {
      rejectDatabase(violations, file, line);
    }
  }
  if (name === 'postgresql.conf' && required.size) rejectDatabase(violations, file, 1);
  if (/\.env(?:\.|$)/i.test(name) && !hostConfigured && /\bPGDATABASE\b/i.test(text)) {
    rejectDatabase(violations, file, 1);
  }
}

function checkDeployment(file: string, text: string, violations: ArchViolation[]): void {
  const reject = (line: number) => violations.push({
    ruleId: 'A-04', file, line, message: 'Unsafe identity or production/CLI port configuration.',
    remediation: 'Set 1–10 numeric GitHub IDs and a distinct CLI_DEV_PORT. Preserve Host and proxy only to 127.0.0.1:{$HTTP_PORT}, without forwarded identity.',
  });
  const lines = text.split(/\r?\n/).map(line => line.split('#')[0]!.trim());
  if (file.startsWith('deploy/proxy/')) {
    let targets = 0;
    for (const [i, line] of lines.entries()) {
      if (/^(?:reverse_proxy|to)\b/.test(line)) {
        targets++;
        if (!/^reverse_proxy\s+127\.0\.0\.1:(?:\{\$HTTP_PORT\}|3000)\s*\{?$/.test(line)) reject(i + 1);
        if (!/^reverse_proxy\s+127\.0\.0\.1:/.test(line)) violations.push({
          ruleId: 'A-12', file, line: i + 1, message: 'Unsafe Caddy upstream.',
          remediation: 'Use only the production loopback upstream 127.0.0.1:{$HTTP_PORT}.',
        });
      }
      if (/^(?:header_up|request_header)\s+[+-]?Host\b/i.test(line) ||
          (!/^header_up\s+-/i.test(line) && /(?:Tailscale-User-|Forwarded|X-Real-Ip)/i.test(line))) reject(i + 1);
    }
    if (targets !== 1) reject(1);
  } else if (/\.env(?:\.|$)/.test(file)) {
    const values = new Map<string, string>();
    for (const [i, line] of lines.entries()) {
      const match = /^(ALLOWED_GITHUB_USER_IDS|CLI_DEV_PORT|HTTP_PORT|AUTH_MODE)=(.*)$/.exec(line);
      if (!match) continue;
      const key = match[1]!, value = match[2]!;
      if (values.has(key)) reject(i + 1);
      values.set(key, value);
      if (key === 'ALLOWED_GITHUB_USER_IDS' && !/^[1-9]\d*(?:,\s*[1-9]\d*){0,9}$/.test(value)) reject(i + 1);
      if (key.endsWith('_PORT') && (!/^[1-9]\d*$/.test(value) || Number(value) > 65535)) reject(i + 1);
    }
    const cli = values.get('CLI_DEV_PORT');
    if ((values.get('AUTH_MODE') === 'cli' && !cli) || cli === (values.get('HTTP_PORT') ?? '3000')) {
      reject(findLineInText(text, cli ? 'CLI_DEV_PORT' : 'AUTH_MODE'));
    }
  }
}

function checkComposeFile(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const raw = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const lineCounter = new LineCounter();
  const doc = YAML.parseDocument(raw, {
    lineCounter,
    strict: true,
    uniqueKeys: true,
  });

  const getNodeLine = (node: unknown): number => {
    if (
      node &&
      typeof node === 'object' &&
      'range' in node &&
      Array.isArray((node as { range?: unknown }).range)
    ) {
      const start = (node as { range: [number, number] }).range[0];
      return lineCounter.linePos(start).line;
    }
    return 1;
  };

  for (const err of doc.errors) {
    const errLine =
      err.pos && err.pos.length > 0 ? lineCounter.linePos(err.pos[0]).line : 1;
    const errCode = typeof err.code === 'string' && err.code.length > 0 ? err.code : 'YAML_ERROR';
    violations.push({
      ruleId: 'A-05',
      file: relFile,
      line: errLine,
      message: `Invalid Compose YAML syntax (${errCode}); refusing unparseable Compose configuration fail-closed.`,
      remediation:
        'Fix YAML syntax errors or duplicate keys in Compose files so every service image and port binding is statically verifiable.',
    });
  }

  // Fail closed on YAML anchors, aliases, and merge keys (`<<`) so effective ports/images/env cannot be hidden
  const scanComposeAnchorsAliases = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return;
    }
    if ('anchor' in node && typeof (node as { anchor?: unknown }).anchor === 'string') {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: getNodeLine(node),
        message: 'YAML anchors are forbidden in Compose files so effective port/image/env bindings remain statically explicit.',
        remediation:
          'Remove YAML anchors, aliases, and `<<` merge keys from Compose files and declare each service binding explicitly.',
      });
    }
    if (YAML.isAlias(node)) {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: getNodeLine(node),
        message: 'YAML aliases are forbidden in Compose files so effective port/image/env bindings cannot bypass A-05 checks.',
        remediation:
          'Remove YAML aliases and `<<` merge keys from Compose files and declare each service binding explicitly.',
      });
      return;
    }
    if (YAML.isMap(node)) {
      for (const pair of node.items) {
        const keyText = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : '';
        if (keyText === '<<') {
          violations.push({
            ruleId: 'A-05',
            file: relFile,
            line: getNodeLine(pair.key),
            message: 'YAML merge key "<<" is forbidden in Compose files.',
            remediation:
              'Remove `<<` merge keys from Compose files and declare each service port/image/env explicitly.',
          });
        }
        scanComposeAnchorsAliases(pair.key);
        scanComposeAnchorsAliases(pair.value);
      }
      return;
    }
    if (YAML.isSeq(node)) {
      for (const item of node.items) {
        scanComposeAnchorsAliases(item);
      }
    }
  };
  scanComposeAnchorsAliases(doc.contents);

  if (!YAML.isMap(doc.contents)) {
    violations.push({
      ruleId: 'A-05',
      file: relFile,
      line: 1,
      message: 'Compose file root must be a YAML mapping.',
      remediation: 'Declare a standard Compose mapping with explicit `services:` entries.',
    });
    return;
  }

  // Reject top-level `include:` indirection that could load uninspected services/ports/images
  const includeNode = doc.get('include', true);
  if (includeNode !== undefined) {
    violations.push({
      ruleId: 'A-05',
      file: relFile,
      line: getNodeLine(includeNode),
      message: 'Top-level Compose `include:` indirection is forbidden under A-05.',
      remediation:
        'Declare all Compose services, images, and port bindings directly in the Compose file without `include:`.',
    });
  }

  const servicesNode = doc.get('services', true);
  if (servicesNode === undefined) {
    return;
  }
  if (!YAML.isMap(servicesNode)) {
    violations.push({
      ruleId: 'A-05',
      file: relFile,
      line: getNodeLine(servicesNode),
      message: 'Compose `services` must be a literal YAML mapping.',
      remediation: 'Declare `services:` as an explicit YAML mapping without aliases or indirection.',
    });
    return;
  }

  const isPostgresService = (
    serviceName: string,
    serviceVal: YAML.YAMLMap,
  ): boolean => {
    if (
      /(?:^|[-_])(postgres(?:ql)?|pg|pgvector|db|database)(?:$|[-_])/i.test(
        serviceName,
      )
    ) {
      return true;
    }
    const imageNode = serviceVal.get('image', true);
    if (
      YAML.isScalar(imageNode) &&
      typeof imageNode.value === 'string' &&
      /(?:postgres|pgvector)/i.test(imageNode.value)
    ) {
      return true;
    }
    const envNode = serviceVal.get('environment', true);
    if (YAML.isMap(envNode)) {
      for (const pair of envNode.items) {
        if (/^POSTGRES_/i.test(String(pair.key))) {
          return true;
        }
      }
    } else if (YAML.isSeq(envNode)) {
      for (const item of envNode.items) {
        if (
          YAML.isScalar(item) &&
          /^POSTGRES_/i.test(String(item.value ?? ''))
        ) {
          return true;
        }
      }
    }
    const portsNode = serviceVal.get('ports', true);
    if (YAML.isSeq(portsNode)) {
      for (const item of portsNode.items) {
        if (
          YAML.isScalar(item) &&
          /(?:^|:)5432(?:\/|$)/.test(String(item.value ?? '').trim())
        ) {
          return true;
        }
        if (
          YAML.isMap(item) &&
          String(item.get('target') ?? '') === '5432'
        ) {
          return true;
        }
      }
    }
    const exposeNode = serviceVal.get('expose', true);
    if (YAML.isSeq(exposeNode)) {
      for (const item of exposeNode.items) {
        if (
          YAML.isScalar(item) &&
          String(item.value ?? '').trim() === '5432'
        ) {
          return true;
        }
      }
    }
    const volumesNode = serviceVal.get('volumes', true);
    if (YAML.isSeq(volumesNode)) {
      for (const item of volumesNode.items) {
        if (
          YAML.isScalar(item) &&
          String(item.value ?? '').includes('/var/lib/postgresql')
        ) {
          return true;
        }
        if (
          YAML.isMap(item) &&
          String(item.get('target') ?? '').includes('/var/lib/postgresql')
        ) {
          return true;
        }
      }
    }
    const tmpfsNode = serviceVal.get('tmpfs', true);
    if (YAML.isSeq(tmpfsNode)) {
      for (const item of tmpfsNode.items) {
        if (
          YAML.isScalar(item) &&
          String(item.value ?? '').includes('/var/lib/postgresql')
        ) {
          return true;
        }
      }
    } else if (
      YAML.isScalar(tmpfsNode) &&
      String(tmpfsNode.value ?? '').includes('/var/lib/postgresql')
    ) {
      return true;
    }
    return false;
  };

  for (const servicePair of servicesNode.items) {
    const serviceName = String(servicePair.key);
    const serviceVal = servicePair.value;
    if (!YAML.isMap(serviceVal)) {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: getNodeLine(serviceVal ?? servicePair.key),
        message: `Compose service "${serviceName}" must be a literal YAML mapping.`,
        remediation:
          'Declare each Compose service as an explicit YAML mapping so image, ports, and environment are statically verifiable.',
      });
      continue;
    }

    // Reject `extends:` indirection that could import uninspected ports/images/env
    const extendsNode = serviceVal.get('extends', true);
    if (extendsNode !== undefined) {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: getNodeLine(extendsNode),
        message: `Compose service "${serviceName}" uses \`extends:\` indirection, which is forbidden under A-05.`,
        remediation:
          'Declare all service `image`, `ports`, and `environment` entries directly in the Compose file without `extends:`.',
      });
    }

    // Check explicit repository allowlist + immutable @sha256: digest pin on every Postgres/DB service
    if (isPostgresService(serviceName, serviceVal)) {
      const imageNode = serviceVal.get('image', true);
      if (
        !YAML.isScalar(imageNode) ||
        typeof imageNode.value !== 'string' ||
        imageNode.value.trim().length === 0
      ) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getNodeLine(imageNode ?? servicePair.key),
          message: `Postgres/DB service "${serviceName}" must declare an allowlisted digest-pinned image.`,
          remediation:
            'Use only an allowlisted PostgreSQL image pinned by immutable digest: `ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:<64-hex-digest>`.',
        });
      } else {
        const imageVal = imageNode.value.trim();
        if (!PG16_DIGEST_REGEX.test(imageVal)) {
          const repoMatch = /^([^:@]+)(?:[:@]|$)/.exec(imageVal);
          const repo = repoMatch?.[1] ?? imageVal;
          if (!ALLOWED_PG_IMAGE_REPOS.has(repo)) {
            violations.push({
              ruleId: 'A-05',
              file: relFile,
              line: getNodeLine(imageNode),
              message: `Postgres/DB service "${serviceName}" uses unallowlisted image repository "${imageVal}".`,
              remediation:
                'Use only an allowlisted PostgreSQL image repository pinned by immutable digest: `ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:<64-hex-digest>`.',
            });
          } else {
            violations.push({
              ruleId: 'A-05',
              file: relFile,
              line: getNodeLine(imageNode),
              message: `Service "${serviceName}" uses unpinned image "${imageVal}" instead of an immutable @sha256: digest.`,
              remediation:
                'Pin PostgreSQL to an immutable image digest: `ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:<64-hex-digest>`.',
            });
          }
        }
      }
    }

    const isDb = isPostgresService(serviceName, serviceVal);
    const ports = serviceVal.get('ports', true);
    if (relFile !== 'docker-compose.test.yml' && /\b(?:PG[A-Z_]+|DATABASE_URL|DB_PASSWORD|ARCHON_\w+_PASSWORD)\b/.test(String(serviceVal))) {
      rejectDatabase(violations, relFile, getNodeLine(servicePair.key));
    }
    if (isDb && relFile !== 'docker-compose.test.yml') {
      rejectDatabase(violations, relFile, getNodeLine(servicePair.key));
    }
    if (ports !== undefined || isDb) {
      const items = YAML.isSeq(ports) ? ports.items : [];
      if (!YAML.isSeq(ports) || (isDb && items.length !== 1)) {
        rejectDatabase(violations, relFile, getNodeLine(ports ?? servicePair.key));
      }
      for (const item of items) {
        const valid = YAML.isScalar(item)
          ? (isDb ? item.value === '127.0.0.1:0:5432' : /^127\.0\.0\.1:/.test(String(item.value)))
          : YAML.isMap(item) && item.get('host_ip') === '127.0.0.1' &&
            (!isDb || (String(item.get('published')) === '0' && String(item.get('target')) === '5432'));
        if (!valid) rejectDatabase(violations, relFile, getNodeLine(item));
      }
    }

    // Check plaintext DB passwords in environment
    const envNode = serviceVal.get('environment', true);
    if (YAML.isMap(envNode)) {
      for (const envPair of envNode.items) {
        const key = String(envPair.key);
        if (!SENSITIVE_DB_ENV_KEY_REGEX.test(key)) {
          continue;
        }
        const val = YAML.isScalar(envPair.value) ? String(envPair.value.value ?? '') : '';
        if (val.length > 0 && !PURE_ENV_VAR_REGEX.test(val.trim())) {
          violations.push({
            ruleId: 'A-05',
            file: relFile,
            line: getNodeLine(envPair.value ?? envPair.key),
            message: `Plaintext DB credential committed in compose environment variable "${key}".`,
            remediation:
              'Remove plaintext DB passwords. Only the test fixture may interpolate its ephemeral secret.',
          });
        }
      }
    } else if (YAML.isSeq(envNode)) {
      for (const item of envNode.items) {
        if (!YAML.isScalar(item) || typeof item.value !== 'string') {
          continue;
        }
        const eqIdx = item.value.indexOf('=');
        if (eqIdx === -1) {
          continue;
        }
        const key = item.value.slice(0, eqIdx).trim();
        const val = item.value.slice(eqIdx + 1).trim();
        if (
          SENSITIVE_DB_ENV_KEY_REGEX.test(key) &&
          val.length > 0 &&
          !PURE_ENV_VAR_REGEX.test(val)
        ) {
          violations.push({
            ruleId: 'A-05',
            file: relFile,
            line: getNodeLine(item),
            message: `Plaintext DB credential committed in compose environment entry "${key}".`,
            remediation:
              'Remove plaintext DB passwords. Only the test fixture may interpolate its ephemeral secret.',
          });
        }
      }
    }
  }
}

function checkKubernetesManifest(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const raw = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const lineCounter = new LineCounter();
  const docs = YAML.parseAllDocuments(raw, { lineCounter });

  for (const doc of docs) {
    if (!YAML.isMap(doc.contents)) {
      continue;
    }
    const apiVersion = doc.get('apiVersion');
    const kind = doc.get('kind');
    if (typeof apiVersion === 'string' && typeof kind === 'string') {
      const looksLikeK8sApi =
        /^(v1|apps\/v1|batch\/v1|networking\.k8s\.io\/|rbac\.authorization\.k8s\.io\/|kustomize\.config\.k8s\.io\/|helm\.toolkit\.fluxcd\.io\/)/.test(
          apiVersion,
        );
      if (K8S_KINDS.has(kind) || looksLikeK8sApi) {
        const apiNode = doc.get('apiVersion', true);
        let line = 1;
        if (
          apiNode &&
          typeof apiNode === 'object' &&
          'range' in apiNode &&
          Array.isArray((apiNode as { range?: unknown }).range)
        ) {
          line = lineCounter.linePos((apiNode as { range: [number, number] }).range[0]).line;
        }
        violations.push({
          ruleId: 'A-02',
          file: relFile,
          line,
          message: `Kubernetes manifest detected (${apiVersion} / ${kind}).`,
          remediation:
            'Remove Kubernetes manifests; Archon-Lite v1 deploys on Ubuntu 26 Server with native Linux Docker Engine (`DockerWorkspaceRuntime`) and `systemd`.',
        });
      }
    }
  }
}

function checkDockerfile(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const lines = fs.readFileSync(path.join(rootDir, relFile), 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed.startsWith('#')) {
      continue;
    }
    if (/\b(?:PG[A-Z_]+|POSTGRES_PASSWORD|DATABASE_URL|ARCHON_\w+_PASSWORD|DB_PASSWORD)\b|postgres(?:ql)?:\/\//i.test(trimmed)) {
      violations.push({
        ruleId: 'A-05', file: relFile, line: i + 1,
        message: 'Database configuration in a Dockerfile.',
        remediation: 'Remove database passwords and endpoints. Production uses native socket peer authentication.',
      });
    }
  }
}

function checkSqlFile(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const lines = fs.readFileSync(path.join(rootDir, relFile), 'utf8').split(/\r?\n/);
  const createTableRegex =
    /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_-]+)"?/i;
  for (let i = 0; i < lines.length; i++) {
    checkSearchSql(lines[i]!, relFile, i + 1, violations);
    const match = createTableRegex.exec(lines[i]!);
    if (match) {
      const tableName = match[1]!.toLowerCase();
      if (LEGACY_ARCHON_DOMAINS.has(tableName)) {
        violations.push({
          ruleId: 'A-03',
          file: relFile,
          line: i + 1,
          message: `Forbidden legacy Archon table "${tableName}" declared in SQL migration.`,
          remediation:
            'Remove legacy non-session tables; Archon-Lite is strictly sessions-only.',
        });
      }
    }
  }
}

interface SystemdDirective {
  section: string;
  key: string;
  value: string;
  line: number;
}

const SYSTEMD_LIST_KEYS = new Set([
  'After',
  'Requires',
  'BindsTo',
  'Wants',
  'ReadWritePaths',
  'ReadOnlyPaths',
  'InaccessiblePaths',
  'RuntimeDirectory',
  'StateDirectory',
  'Environment',
  'EnvironmentFile',
  'ExecStartPre',
  'ExecStart',
  'ExecStartPost',
  'ExecReload',
  'ExecStop',
  'LoadCredential',
  'LoadCredentialEncrypted',
  'SetCredential',
]);

function parseSystemdUnit(content: string): SystemdDirective[] {
  const directives: SystemdDirective[] = [];
  const lines = content.split(/\r?\n/);
  let section = '';

  for (let i = 0; i < lines.length; i++) {
    let rawLine = lines[i]!;
    const startLine = i + 1;
    let trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
    }

    // Handle systemd INI line continuations ending with `\`
    while (trimmed.endsWith('\\') && i + 1 < lines.length) {
      trimmed = trimmed.slice(0, -1).trimEnd();
      i++;
      rawLine = lines[i]!;
      const nextTrimmed = rawLine.trim();
      if (nextTrimmed.startsWith('#') || nextTrimmed.startsWith(';')) {
        continue;
      }
      trimmed = `${trimmed} ${nextTrimmed}`.trim();
    }

    const sectionMatch = /^\[([A-Za-z0-9_-]+)\]$/.exec(trimmed);
    if (sectionMatch) {
      section = sectionMatch[1]!;
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      directives.push({
        section,
        key: trimmed.slice(0, eqIdx).trim(),
        value: trimmed.slice(eqIdx + 1).trim(),
        line: startLine,
      });
    }
  }

  return directives;
}

function getEffectiveSystemdScalar(
  directives: SystemdDirective[],
  section: string,
  key: string,
): SystemdDirective | undefined {
  let last: SystemdDirective | undefined;
  for (const d of directives) {
    if (d.section === section && d.key === key) {
      last = d;
    }
  }
  return last;
}

function getEffectiveSystemdList(
  directives: SystemdDirective[],
  section: string,
  key: string,
): SystemdDirective[] {
  const effective: SystemdDirective[] = [];
  for (const d of directives) {
    if (d.section !== section || d.key !== key) {
      continue;
    }
    if (d.value === '') {
      effective.length = 0;
    } else {
      effective.push(d);
    }
  }
  return effective;
}

function getAllEffectiveSystemdDirectives(
  directives: SystemdDirective[],
): SystemdDirective[] {
  const seenKeys = new Map<string, { section: string; key: string }>();
  for (const d of directives) {
    const id = `${d.section}\0${d.key}`;
    if (!seenKeys.has(id)) {
      seenKeys.set(id, { section: d.section, key: d.key });
    }
  }
  const result: SystemdDirective[] = [];
  for (const { section, key } of seenKeys.values()) {
    if (SYSTEMD_LIST_KEYS.has(key)) {
      result.push(...getEffectiveSystemdList(directives, section, key));
    } else {
      const scalar = getEffectiveSystemdScalar(directives, section, key);
      if (scalar) {
        result.push(scalar);
      }
    }
  }
  return result;
}

function checkSystemdUnit(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const raw = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const directives = parseSystemdUnit(raw);
  const effectiveDirectives = getAllEffectiveSystemdDirectives(directives);
  const baseName = path.basename(relFile);
  const isRuntimeService = baseName === 'archon-lite.service';
  const isRootless = relFile.includes('/rootless/');

  // Effective directives only: last scalar assignment wins per section.
  for (const d of effectiveDirectives) {
    if (
      d.key === 'MemoryDenyWriteExecute' &&
      /^(yes|true|1|on)$/i.test(d.value)
    ) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: d.line,
        message: `Forbidden directive \`MemoryDenyWriteExecute=${d.value}\` under [${d.section}] breaks Node.js V8 JIT.`,
        remediation:
          'Remove `MemoryDenyWriteExecute=yes` from systemd units running Node.js 24 (V8 JIT requires executable heap mappings).',
      });
    }
  }

  const forbiddenCredential = /(?:\bPG(?:PASSWORD|PASSFILE|SERVICE\w*|SSL\w*|USER|HOSTADDR|OPTIONS|PORT)|\bDATABASE_URL|(?:db|postgres|archon)_\w*password|db_archon|archon_db)/i;
  if (!isRuntimeService) {
    violations.push({
      ruleId: 'A-12', file: relFile, line: 1, message: 'Unsupported maintenance or auxiliary unit.',
      remediation: 'Remove maintenance units; never run archon-admin as a service.',
    });
    return;
  }
  for (const d of effectiveDirectives) {
    if (d.section === 'Service' &&
        (d.key === 'Group' || (d.key === 'DynamicUser' && /^(yes|true|1|on)$/i.test(d.value)))) {
      violations.push({
        ruleId: 'A-12', file: relFile, line: d.line,
        message: `Forbidden rootless identity change in ${d.key}.`,
        remediation: 'Keep the User=archon-lite peer identity without maintenance, Group or DynamicUser switches.',
      });
    } else if (/archon[_-](admin|migrator)/i.test(d.value) || forbiddenCredential.test(d.value)) {
      violations.push({
        ruleId: 'A-12', file: relFile, line: d.line,
        message: `Forbidden maintenance identity or database setting in ${d.key}.`,
        remediation: 'Keep maintenance identities and credentials out of daemon units; use only the archon-lite peer.',
      });
    }
  }

  const requiredRuntimeDirectives: Array<[string, string]> = [
    ['UMask', '0077'],
    ['ProtectSystem', 'strict'],
    ['NoNewPrivileges', 'yes'],
    ['KillMode', 'control-group'],
    ['Restart', 'on-failure'],
    ['User', 'archon-lite'],
    ['StateDirectoryMode', '0700'],
    ['RuntimeDirectoryMode', '0700'],
  ];
  for (const [key, expected] of requiredRuntimeDirectives) {
    const effective = getEffectiveSystemdScalar(directives, 'Service', key);
    if (effective?.value !== expected) {
      violations.push({
        ruleId: 'A-12', file: relFile, line: effective?.line ?? 1,
        message: `Runtime systemd unit "${baseName}" requires effective ${key}=${expected}.`,
        remediation: `Set ${key}=${expected} under [Service] in ${relFile} without later overrides${key === 'User' ? ' to the peer identity' : ''}.`,
      });
    }
  }

  if (relFile !== 'deploy/systemd/rootless/archon-lite.service') {
    violations.push({
      ruleId: 'A-12', file: relFile, line: 1,
      message: 'Unsupported runtime profile. Use user docker.service only.',
      remediation: 'Deploy the rootless system unit with User=archon-lite; remove rootful Docker.',
    });
  }
  for (const [key, value] of [
    ['StateDirectory', 'archon-lite'], ['RuntimeDirectory', 'archon-lite'],
    ['EnvironmentFile', '/etc/archon-lite/postgres.env'],
  ] as const) {
    const list = getEffectiveSystemdList(directives, 'Service', key);
    if (list.length !== 1 || list[0]?.value !== value) violations.push({
      ruleId: 'A-12', file: relFile, line: list.at(-1)?.line ?? 1,
      message: `Invalid effective ${key}.`, remediation: `Require ${key}=${value} on the rootless unit.`,
    });
  }
  if (isRootless) {
    for (const depKey of ['After', 'Requires', 'BindsTo', 'Wants']) {
      for (const d of getEffectiveSystemdList(directives, 'Unit', depKey)) {
        if (/(?:^|\s)docker\.service(?:\s|$)/.test(d.value)) {
          violations.push({
            ruleId: 'A-12',
            file: relFile,
            line: d.line,
            message: `Rootless systemd unit must not depend on system [Unit] \`${d.key}=${d.value}\` (docker.service).`,
            remediation:
              'Remove system `After=/Requires=docker.service` from rootless units; use user `docker.service` with `loginctl enable-linger` and an explicit `DOCKER_HOST` startup probe.',
          });
        }
      }
    }

    const effectiveReadWritePaths = getEffectiveSystemdList(
      directives,
      'Service',
      'ReadWritePaths',
    );
    for (const d of effectiveReadWritePaths) {
      if (d.value.split(/\s+/).some(p => !['/run/archon-lite', '/var/lib/archon-lite'].includes(p))) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: d.line,
          message: `Rootless systemd unit sets overly broad [Service] ReadWritePaths (${d.value}).`,
          remediation:
            'Restrict ReadWritePaths to /var/lib/archon-lite and /run/archon-lite; keep independent controls read-only.',
        });
      }
    }

    if (effectiveReadWritePaths.length === 0) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: 1,
        message:
          'Rootless systemd unit is missing effective narrow `ReadWritePaths=` under [Service].',
        remediation:
          'Declare narrow ReadWritePaths=/var/lib/archon-lite /run/archon-lite under [Service].',
      });
    }

    const effectiveEnvs = getEffectiveSystemdList(
      directives,
      'Service',
      'Environment',
    );
    const hosts = effectiveEnvs.filter(d => d.value.includes('DOCKER_HOST='));
    const hasDockerHostEnv = hosts.length === 1 &&
      /^DOCKER_HOST=unix:\/\/\/run\/user\/[1-9]\d*\/docker\.sock$/.test(hosts[0]!.value);
    const effectiveExecStartPre = getEffectiveSystemdList(
      directives,
      'Service',
      'ExecStartPre',
    );
    const hasStartupProbe = effectiveExecStartPre.some(d => /\btimeout\s+[1-9]\d*s?\s+\S*docker\s+info\b/.test(d.value));
    if (!hasDockerHostEnv || !hasStartupProbe) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: 1,
        message:
          'Rootless systemd unit must declare effective [Service] `Environment=DOCKER_HOST=...` and an explicit startup reachability probe (`ExecStartPre=`).',
        remediation:
          'Set Environment=DOCKER_HOST=unix:///run/user/<uid>/docker.sock and bound the Docker startup probe with timeout.',
      });
    }
  }

}

function getEdgeViolationRemediation(sourceDir: string, targetDir: string): string {
  if (sourceDir === 'web' && targetDir === 'auth') {
    return `Inject AuthWebPort via daemon-app per the ${matrix}.`;
  }
  if (sourceDir === 'web' && targetDir === 'storage') {
    return `Access domain operations via L3 services per the ${matrix}.`;
  }
  if (targetDir === 'storage' && Object.hasOwn(INJECTED_PORTS, sourceDir)) {
    return `Remove L3->L1 skip-layer import; inject ${INJECTED_PORTS[sourceDir]} via daemon-app per the ${matrix}.`;
  }
  if (targetDir === 'storage' && sourceDir === 'orchestrator') {
    return `Use the Session barrel, never storage or SessionStorePort directly, per the ${matrix}.`;
  }
  const sourceLayer = COMPONENT_LAYERS[sourceDir];
  const targetLayer = COMPONENT_LAYERS[targetDir];
  if (sourceLayer !== undefined && targetLayer !== undefined) {
    if (sourceLayer === targetLayer) {
      return `Remove disallowed same-layer import; follow the acyclic ${matrix}.`;
    }
    if (sourceLayer < targetLayer) {
      return `Remove upward import; follow the acyclic ${matrix}.`;
    }
  }
  return `Remove disallowed import from ${sourceDir} to ${targetDir}; follow the ${matrix}.`;
}

interface StorageModuleTaintInfo {
  taintedExports: Set<string>;
  taintedLocalSymbols: Set<string>;
  hasAnyTaintedExport: boolean;
}

const PG_POOL_TYPE_NAMES = new Set(['Pool', 'PoolClient', 'Client']);
const PG_POOL_FACTORY_NAME_REGEX = /^(get|create|export|raw).*Pool$/i;

function resolveStorageLocalModule(
  rootDir: string,
  fromRelFile: string,
  specifier: string,
): string | null {
  if (!specifier.startsWith('.')) {
    return null;
  }
  const baseRel = toPosix(
    path.normalize(path.join(path.dirname(fromRelFile), specifier)),
  );
  const stripped = baseRel.replace(/\.(?:[cm]?js|[cm]?ts|tsx)$/i, '');
  const candidates = [
    baseRel,
    `${stripped}.ts`,
    `${stripped}.mts`,
    `${stripped}.tsx`,
    `${stripped}.js`,
    `${stripped}.mjs`,
    `${stripped}/index.ts`,
    `${stripped}/index.mts`,
    `${stripped}/index.js`,
  ];
  for (const candidate of candidates) {
    if (!candidate.startsWith('src/storage/')) {
      continue;
    }
    const full = path.join(rootDir, candidate);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return candidate;
    }
  }
  return null;
}

function analyzeStorageModule(
  rootDir: string,
  relFile: string,
  cache: Map<string, StorageModuleTaintInfo>,
  visiting: Set<string>,
): StorageModuleTaintInfo {
  const cached = cache.get(relFile);
  if (cached) {
    return cached;
  }
  if (visiting.has(relFile)) {
    return {
      taintedExports: new Set(),
      taintedLocalSymbols: new Set(),
      hasAnyTaintedExport: false,
    };
  }
  visiting.add(relFile);

  const content = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const sourceFile = ts.createSourceFile(
    relFile,
    content,
    ts.ScriptTarget.Latest,
    true,
  );

  const pgCtors = new Set<string>();
  const pgNamespaces = new Set<string>();
  const taintedLocalSymbols = new Set<string>();
  const taintedModuleNamespaces = new Map<string, StorageModuleTaintInfo>();
  const taintedExports = new Set<string>();

  const referencesPgPoolType = (typeNode: ts.TypeNode | undefined): boolean => {
    if (!typeNode) {
      return false;
    }
    let found = false;
    const scan = (node: ts.Node): void => {
      if (ts.isTypeReferenceNode(node)) {
        const name = node.typeName.getText(sourceFile);
        const lastSegment = name.split('.').pop() ?? name;
        if (PG_POOL_TYPE_NAMES.has(lastSegment) || pgCtors.has(lastSegment)) {
          found = true;
          return;
        }
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal) &&
        isPgPackage(node.argument.literal.text)
      ) {
        if (!node.qualifier) {
          found = true;
          return;
        }
        const qName = node.qualifier.getText(sourceFile);
        const lastSegment = qName.split('.').pop() ?? qName;
        if (PG_POOL_TYPE_NAMES.has(lastSegment)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(typeNode);
    return found;
  };

  // Step 1: Analyze imports from `pg` and local `./` storage modules
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue;
    }
    const spec = stmt.moduleSpecifier.text;
    const clause = stmt.importClause;
    if (!clause) {
      continue;
    }

    if (isPgPackage(spec)) {
      if (clause.name) {
        pgNamespaces.add(clause.name.text);
        taintedLocalSymbols.add(clause.name.text);
      }
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        pgNamespaces.add(bindings.name.text);
        taintedLocalSymbols.add(bindings.name.text);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const origName = el.propertyName?.text ?? el.name.text;
          if (PG_POOL_TYPE_NAMES.has(origName)) {
            pgCtors.add(el.name.text);
            taintedLocalSymbols.add(el.name.text);
          }
        }
      }
    } else if (spec.startsWith('.')) {
      const targetFile = resolveStorageLocalModule(rootDir, relFile, spec);
      if (!targetFile) {
        continue;
      }
      const depInfo = analyzeStorageModule(rootDir, targetFile, cache, visiting);
      if (clause.name && depInfo.taintedExports.has('default')) {
        taintedLocalSymbols.add(clause.name.text);
      }
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        taintedModuleNamespaces.set(bindings.name.text, depInfo);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const origName = el.propertyName?.text ?? el.name.text;
          if (depInfo.taintedExports.has(origName)) {
            taintedLocalSymbols.add(el.name.text);
          }
        }
      }
    }
  }

  const isTaintedExpr = (
    expr: ts.Expression,
    scopeTainted: Set<string>,
  ): boolean => {
    let u = unwrapExpression(expr);
    if (ts.isAwaitExpression(u)) {
      u = unwrapExpression(u.expression);
    }

    if (ts.isIdentifier(u)) {
      return scopeTainted.has(u.text);
    }

    if (ts.isNewExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (
        ts.isIdentifier(callee) &&
        (pgCtors.has(callee.text) || PG_POOL_TYPE_NAMES.has(callee.text))
      ) {
        return true;
      }
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        pgNamespaces.has(callee.expression.text) &&
        PG_POOL_TYPE_NAMES.has(callee.name.text)
      ) {
        return true;
      }
    }

    if (ts.isPropertyAccessExpression(u)) {
      if (
        ts.isIdentifier(u.expression) &&
        pgNamespaces.has(u.expression.text) &&
        PG_POOL_TYPE_NAMES.has(u.name.text)
      ) {
        return true;
      }
      if (ts.isIdentifier(u.expression)) {
        const nsInfo = taintedModuleNamespaces.get(u.expression.text);
        if (nsInfo?.taintedExports.has(u.name.text)) {
          return true;
        }
      }
    }

    if (ts.isCallExpression(u)) {
      const callee = unwrapExpression(u.expression);
      if (ts.isIdentifier(callee) && scopeTainted.has(callee.text)) {
        return true;
      }
      if (ts.isPropertyAccessExpression(callee)) {
        if (
          callee.name.text === 'connect' &&
          isTaintedExpr(callee.expression, scopeTainted)
        ) {
          return true;
        }
        if (ts.isIdentifier(callee.expression)) {
          const nsInfo = taintedModuleNamespaces.get(callee.expression.text);
          if (nsInfo?.taintedExports.has(callee.name.text)) {
            return true;
          }
        }
      }
    }

    if (ts.isArrowFunction(u) || ts.isFunctionExpression(u)) {
      if (referencesPgPoolType(u.type)) {
        return true;
      }
      return functionBodyReturnsTainted(u.body, scopeTainted);
    }

    if (ts.isObjectLiteralExpression(u)) {
      for (const prop of u.properties) {
        if (
          ts.isShorthandPropertyAssignment(prop) &&
          scopeTainted.has(prop.name.text)
        ) {
          return true;
        }
        if (
          ts.isPropertyAssignment(prop) &&
          isTaintedExpr(prop.initializer, scopeTainted)
        ) {
          return true;
        }
        if (
          (ts.isMethodDeclaration(prop) || ts.isGetAccessorDeclaration(prop)) &&
          (referencesPgPoolType(prop.type) ||
            functionBodyReturnsTainted(prop.body, scopeTainted))
        ) {
          return true;
        }
        if (
          ts.isSpreadAssignment(prop) &&
          isTaintedExpr(prop.expression, scopeTainted)
        ) {
          return true;
        }
      }
    }

    if (ts.isArrayLiteralExpression(u)) {
      return u.elements.some((el) => isTaintedExpr(el, scopeTainted));
    }

    if (ts.isConditionalExpression(u)) {
      return (
        isTaintedExpr(u.whenTrue, scopeTainted) ||
        isTaintedExpr(u.whenFalse, scopeTainted)
      );
    }

    return false;
  };

  const functionBodyReturnsTainted = (
    body: ts.ConciseBody | undefined,
    outerTainted: Set<string>,
  ): boolean => {
    if (!body) {
      return false;
    }
    if (!ts.isBlock(body)) {
      return isTaintedExpr(body, outerTainted);
    }

    const localTainted = new Set(outerTainted);
    let returnsTainted = false;

    const scanBlock = (node: ts.Node): void => {
      if (returnsTainted) {
        return;
      }
      if (
        node !== body &&
        (ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isArrowFunction(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isClassDeclaration(node))
      ) {
        return;
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        if (
          referencesPgPoolType(node.type) ||
          (node.initializer && isTaintedExpr(node.initializer, localTainted))
        ) {
          localTainted.add(node.name.text);
        }
      } else if (ts.isReturnStatement(node) && node.expression) {
        if (isTaintedExpr(node.expression, localTainted)) {
          returnsTainted = true;
          return;
        }
      }
      ts.forEachChild(node, scanBlock);
    };

    scanBlock(body);
    return returnsTainted;
  };

  // Step 2: Fixed-point taint propagation across top-level declarations
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const stmt of sourceFile.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        const fnName = stmt.name.text;
        if (
          !taintedLocalSymbols.has(fnName) &&
          (PG_POOL_FACTORY_NAME_REGEX.test(fnName) ||
            referencesPgPoolType(stmt.type) ||
            functionBodyReturnsTainted(stmt.body, taintedLocalSymbols))
        ) {
          taintedLocalSymbols.add(fnName);
          changed = true;
        }
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) {
            continue;
          }
          const varName = decl.name.text;
          if (
            !taintedLocalSymbols.has(varName) &&
            (PG_POOL_FACTORY_NAME_REGEX.test(varName) ||
              PG_POOL_TYPE_NAMES.has(varName) ||
              referencesPgPoolType(decl.type) ||
              (decl.initializer &&
                isTaintedExpr(decl.initializer, taintedLocalSymbols)))
          ) {
            taintedLocalSymbols.add(varName);
            changed = true;
          }
        }
      } else if (ts.isTypeAliasDeclaration(stmt)) {
        if (
          !taintedLocalSymbols.has(stmt.name.text) &&
          referencesPgPoolType(stmt.type)
        ) {
          taintedLocalSymbols.add(stmt.name.text);
          changed = true;
        }
      }
    }
    if (!changed) {
      break;
    }
  }

  // Step 3: Collect exported symbols that are tainted
  for (const stmt of sourceFile.statements) {
    if (ts.isExportAssignment(stmt)) {
      if (isTaintedExpr(stmt.expression, taintedLocalSymbols)) {
        taintedExports.add('default');
      }
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        if (isPgPackage(spec)) {
          if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
            for (const el of stmt.exportClause.elements) {
              taintedExports.add(el.name.text);
            }
          } else {
            taintedExports.add('*');
          }
        } else if (spec.startsWith('.')) {
          const targetFile = resolveStorageLocalModule(rootDir, relFile, spec);
          if (targetFile) {
            const depInfo = analyzeStorageModule(
              rootDir,
              targetFile,
              cache,
              visiting,
            );
            if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
              for (const el of stmt.exportClause.elements) {
                const origName = el.propertyName?.text ?? el.name.text;
                if (depInfo.taintedExports.has(origName)) {
                  taintedExports.add(el.name.text);
                }
              }
            } else if (
              stmt.exportClause &&
              ts.isNamespaceExport(stmt.exportClause)
            ) {
              if (depInfo.hasAnyTaintedExport) {
                taintedExports.add(stmt.exportClause.name.text);
              }
            } else if (!stmt.exportClause) {
              for (const exp of depInfo.taintedExports) {
                if (exp !== 'default') {
                  taintedExports.add(exp);
                }
              }
            }
          }
        }
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const localName = el.propertyName?.text ?? el.name.text;
          if (taintedLocalSymbols.has(localName)) {
            taintedExports.add(el.name.text);
          }
        }
      }
      continue;
    }

    const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    const isExported = Boolean(
      modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    );
    const isDefault = Boolean(
      modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
    );
    if (!isExported) {
      continue;
    }

    if (ts.isFunctionDeclaration(stmt)) {
      const fnName = stmt.name?.text;
      const tainted =
        (fnName ? taintedLocalSymbols.has(fnName) : false) ||
        referencesPgPoolType(stmt.type) ||
        functionBodyReturnsTainted(stmt.body, taintedLocalSymbols);
      if (tainted) {
        if (isDefault) {
          taintedExports.add('default');
        }
        if (fnName) {
          taintedExports.add(fnName);
        }
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && taintedLocalSymbols.has(decl.name.text)) {
          taintedExports.add(decl.name.text);
        }
      }
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      if (taintedLocalSymbols.has(stmt.name.text)) {
        taintedExports.add(stmt.name.text);
      }
    }
  }

  visiting.delete(relFile);
  const info: StorageModuleTaintInfo = {
    taintedExports,
    taintedLocalSymbols,
    hasAnyTaintedExport: taintedExports.size > 0,
  };
  cache.set(relFile, info);
  return info;
}

function checkStorageBarrelExports(
  rootDir: string,
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  const cache = new Map<string, StorageModuleTaintInfo>();
  const selfInfo = analyzeStorageModule(rootDir, relFile, cache, new Set());

  const referencesPgPoolType = (typeNode: ts.TypeNode | undefined): boolean => {
    if (!typeNode) {
      return false;
    }
    let found = false;
    const scan = (node: ts.Node): void => {
      if (ts.isTypeReferenceNode(node)) {
        const name = node.typeName.getText(sourceFile);
        const lastSegment = name.split('.').pop() ?? name;
        if (PG_POOL_TYPE_NAMES.has(lastSegment)) {
          found = true;
          return;
        }
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal) &&
        isPgPackage(node.argument.literal.text)
      ) {
        if (!node.qualifier) {
          found = true;
          return;
        }
        const qName = node.qualifier.getText(sourceFile);
        const lastSegment = qName.split('.').pop() ?? qName;
        if (PG_POOL_TYPE_NAMES.has(lastSegment)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(typeNode);
    return found;
  };

  for (const stmt of sourceFile.statements) {
    // 1. `export ... from '...'` and local named export lists `export { a, b }`
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        if (isPgPackage(spec)) {
          violations.push({
            ruleId: 'A-05',
            file: relFile,
            line: getLineNumber(sourceFile, stmt),
            message: 'src/storage/index.ts must not re-export raw `pg` symbols.',
            remediation:
              'Keep raw `pg` pools private inside `storage-core` and export only typed domain repositories.',
          });
          continue;
        }

        if (spec.startsWith('.')) {
          const targetFile = resolveStorageLocalModule(rootDir, relFile, spec);
          const depInfo = targetFile
            ? analyzeStorageModule(rootDir, targetFile, cache, new Set())
            : null;

          if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
            for (const el of stmt.exportClause.elements) {
              const origName = el.propertyName?.text ?? el.name.text;
              const exportedName = el.name.text;
              if (
                depInfo?.taintedExports.has(origName) ||
                PG_POOL_FACTORY_NAME_REGEX.test(origName) ||
                PG_POOL_FACTORY_NAME_REGEX.test(exportedName) ||
                PG_POOL_TYPE_NAMES.has(origName) ||
                PG_POOL_TYPE_NAMES.has(exportedName)
              ) {
                violations.push({
                  ruleId: 'A-05',
                  file: relFile,
                  line: getLineNumber(sourceFile, el),
                  message: `src/storage/index.ts re-exports raw pg pool/client symbol "${exportedName}" from "${spec}".`,
                  remediation:
                    'Keep raw `pg` pools strictly private inside `storage-core`; export only typed domain repositories implementing `*StorePort`.',
                });
              }
            }
          } else if (depInfo?.hasAnyTaintedExport) {
            violations.push({
              ruleId: 'A-05',
              file: relFile,
              line: getLineNumber(sourceFile, stmt),
              message: `src/storage/index.ts wildcard re-export from "${spec}" exposes raw pg pool/client symbol(s) (${[...depInfo.taintedExports].join(', ')}).`,
              remediation:
                'Do not wildcard re-export internal modules containing raw `pg` pools from `src/storage/index.ts`; export only typed domain repositories.',
            });
          }
        }
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const localName = el.propertyName?.text ?? el.name.text;
          const exportedName = el.name.text;
          if (
            selfInfo.taintedLocalSymbols.has(localName) ||
            PG_POOL_FACTORY_NAME_REGEX.test(localName) ||
            PG_POOL_FACTORY_NAME_REGEX.test(exportedName) ||
            PG_POOL_TYPE_NAMES.has(localName) ||
            PG_POOL_TYPE_NAMES.has(exportedName)
          ) {
            violations.push({
              ruleId: 'A-05',
              file: relFile,
              line: getLineNumber(sourceFile, el),
              message: `src/storage/index.ts exports raw pg pool/client symbol "${exportedName}" via named export list.`,
              remediation:
                'Keep raw `pg` pools strictly private inside `storage-core`; export only typed domain repositories implementing `*StorePort`.',
            });
          }
        }
      }
      continue;
    }

    // 2. `export default <expr>` / `export = <expr>`
    if (ts.isExportAssignment(stmt)) {
      if (selfInfo.taintedExports.has('default')) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, stmt),
          message:
            'src/storage/index.ts default-exports a raw pg pool/client value or factory.',
          remediation:
            'Keep raw `pg` pools strictly private inside `storage-core`; export only typed domain repositories implementing `*StorePort`.',
        });
      }
      continue;
    }

    const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    const isExported = Boolean(
      modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    );
    const isDefault = Boolean(
      modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
    );
    if (!isExported) {
      continue;
    }

    if (ts.isFunctionDeclaration(stmt)) {
      const fnName = stmt.name?.text ?? 'default';
      const tainted =
        (stmt.name
          ? selfInfo.taintedExports.has(stmt.name.text) ||
            PG_POOL_FACTORY_NAME_REGEX.test(stmt.name.text)
          : false) ||
        (isDefault && selfInfo.taintedExports.has('default')) ||
        referencesPgPoolType(stmt.type);
      if (tainted) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, stmt),
          message: `src/storage/index.ts exports raw pg pool factory "${fnName}".`,
          remediation:
            'Keep raw `pg` pools strictly private inside `storage-core`; export typed domain repositories implementing `*StorePort`.',
        });
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) {
          continue;
        }
        const varName = decl.name.text;
        if (
          selfInfo.taintedExports.has(varName) ||
          PG_POOL_FACTORY_NAME_REGEX.test(varName) ||
          PG_POOL_TYPE_NAMES.has(varName) ||
          referencesPgPoolType(decl.type)
        ) {
          violations.push({
            ruleId: 'A-05',
            file: relFile,
            line: getLineNumber(sourceFile, decl),
            message: `src/storage/index.ts exports raw pg pool symbol "${varName}".`,
            remediation:
              'Keep raw `pg` pools strictly private inside `storage-core`; export typed domain repositories implementing `*StorePort`.',
          });
        }
      }
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      if (
        selfInfo.taintedExports.has(stmt.name.text) ||
        referencesPgPoolType(stmt.type)
      ) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, stmt),
          message: `src/storage/index.ts exports raw pg pool/client type alias "${stmt.name.text}".`,
          remediation:
            'Keep raw `pg` pool/client types strictly private inside `storage-core`; export typed domain repository interfaces only.',
        });
      }
    } else if (ts.isClassDeclaration(stmt)) {
      const exposesPoolMember = stmt.members.some((member) => {
        if (
          (ts.isPropertyDeclaration(member) ||
            ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member)) &&
          referencesPgPoolType(member.type)
        ) {
          return true;
        }
        return false;
      });
      if (exposesPoolMember) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, stmt),
          message: `src/storage/index.ts exports class "${stmt.name?.text ?? 'default'}" exposing raw pg pool/client member.`,
          remediation:
            'Keep raw `pg` pools strictly private inside `storage-core`; export typed domain repositories implementing `*StorePort`.',
        });
      }
    }
  }
}

function callName(call: ts.CallExpression): string {
  const expr = call.expression;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) return expr.argumentExpression.text;
  return ts.isIdentifier(expr) ? expr.text : '';
}

function staticToken(expr?: ts.Expression): string | undefined {
  const value = expr && unwrapExpression(expr);
  return value && ts.isStringLiteralLike(value) ? value.text : undefined;
}

function rejectWorkspace(source: ts.SourceFile, node: ts.Node, violations: ArchViolation[], reason: string): void {
  violations.push({
    ruleId: 'A-06', file: source.fileName, line: getLineNumber(source, node), message: reason,
    remediation: 'Use broker-only linked worktrees, hardened offline --network=none read-only file views and run_check(checkId). Prepare only outside the workspace with npm ci --ignore-scripts --no-audit --no-fund.',
  });
}

const prepareArgs = ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];

const processMethod = /^(?:(?:exec(?:File)?|spawn)(?:Sync)?|fork)$/;

function executionGuard(source: ts.SourceFile, violations: ArchViolation[]): (node: ts.Node) => void {
  const namespaces = new Set<string>();
  const methods = new Map<string, string>();
  const isProcessModule = (expr?: ts.Expression) => /^(?:node:)?child_process$/.test(staticToken(expr) ?? '');
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || !isProcessModule(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    if (clause?.name) namespaces.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const spec of bindings.elements) {
        const name = spec.propertyName?.text ?? spec.name.text;
        if (name === 'default') namespaces.add(spec.name.text);
        else if (processMethod.test(name)) methods.set(spec.name.text, name);
      }
    }
  }
  return node => {
    if (ts.isStringLiteralLike(node) && isProcessModule(node) &&
        !(ts.isImportDeclaration(node.parent) && node.parent.moduleSpecifier === node)) {
      return rejectWorkspace(source, node, violations, 'Use direct static child_process imports for checked execution.');
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      const expr = node.expression;
      const member = ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr);
      // RegExp.exec and WorkspaceRuntime.exec are not child processes.
      if (name === 'exec' && member && !namespaces.has(expr.expression.getText(source)) &&
          !/^(?:cp|childProcess)$/.test(expr.expression.getText(source))) return;
      checkExecution(source, node, violations, ts.isIdentifier(expr) ? methods.get(name) ?? name : name);
    }
    if (!ts.isIdentifier(node) || (!methods.has(node.text) && !namespaces.has(node.text))) return;
    const parent = node.parent;
    if (ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent) || ts.isImportClause(parent) ||
        (ts.isPropertyAccessExpression(parent) && parent.name === node)) return;
    // A wrapped or reassigned process function no longer has inspectable argv.
    const target = namespaces.has(node.text) &&
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) ? parent : node;
    if (ts.isCallExpression(target.parent) && target.parent.expression === target &&
        (methods.has(node.text) || processMethod.test(callName(target.parent)))) return;
    rejectWorkspace(source, node, violations, 'Call imported process functions directly with checked argv.');
  };
}

function dockerArgs(args: ts.Expression | undefined): ts.ArrayLiteralExpression | undefined {
  if (!args) return undefined;
  if (ts.isArrayLiteralExpression(args)) return args;
  if (!ts.isIdentifier(args)) return undefined;
  const scope = ts.findAncestor(args, n => ts.isBlock(n) || ts.isSourceFile(n));
  if (!scope || !(ts.isBlock(scope) || ts.isSourceFile(scope))) return undefined;
  // A const array is still mutable. Only accept a single use at the call site.
  let initializer: ts.Expression | undefined;
  let references = 0;
  const argsName = args.text;
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && node.text === argsName) references++;
    ts.forEachChild(node, visit);
  }
  for (const statement of scope.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === argsName && decl.initializer && decl.end < args.pos) {
          initializer = unwrapExpression(decl.initializer);
        }
      }
    }
    visit(statement);
  }
  return references === 2 && initializer && ts.isArrayLiteralExpression(initializer) ? initializer : undefined;
}

function checkExecution(source: ts.SourceFile, call: ts.CallExpression, violations: ArchViolation[], name: string): void {
  const [program, args, options] = call.arguments;
  const executable = path.posix.basename(staticToken(program) ?? '');
  const broker = source.fileName.startsWith('src/sandbox/');
  const operator = source.fileName.startsWith('docker/workspace/');
  const reject = (reason: string) => rejectWorkspace(source, call, violations, reason);
  if (name === 'defineTool' && /^(?:run_command|exec|shell|install|prepare_dependencies)$/.test(executable)) {
    return reject('Unapproved execution tool.');
  }
  if (!operator && /^(?:prepare(?:Npm|Dependencies)|installDependencies|cloneRepository)$/.test(name)) {
    return reject('Provisioning or cloning during coding.');
  }
  if (!processMethod.test(name)) return;
  if (source.fileName.startsWith('src/storage/') && /^(?:spawnSync|execFileSync)$/.test(name) &&
      /^\/usr\/bin\/(?:id|ls|stat)$/.test(staticToken(program) ?? '') &&
      args && ts.isArrayLiteralExpression(args) && literalObject(options) && !findObjectProperty(options, 'shell')) return;
  if (operator) {
    if (executable !== 'npm' || !/^(?:execFile|spawn)(?:Sync)?$/.test(name) ||
        !args || !ts.isArrayLiteralExpression(args) || args.elements.length !== prepareArgs.length ||
        !args.elements.every((arg, i) => staticToken(arg) === prepareArgs[i]) ||
        (options && (!literalObject(options) || findObjectProperty(options, 'shell')))) {
      reject('Operator preparation requires fixed, script-disabled npm argv.');
    }
    return;
  }
  if (!broker || !['git', 'docker'].includes(executable) || /^(?:exec(?:Sync)?|fork)$/.test(name) ||
      (options && (!literalObject(options) || findObjectProperty(options, 'shell')))) {
    return reject('Arbitrary host execution, installation or unbrokered Git.');
  }
  if (executable === 'docker') {
    const argv = dockerArgs(args)?.elements;
    const command = staticToken(argv?.[0]);
    if (!argv || !command || !/^(?:run|create|exec|start|stop|kill|rm|inspect|wait|logs|cp)$/.test(command) ||
        argv.some(ts.isSpreadElement) || (command === 'exec' &&
          (staticToken(argv[1])?.startsWith('-') || !staticToken(argv[2]) || staticToken(argv[2])?.startsWith('-')))) {
      reject('Require a fixed Docker command and directly inspectable argv.');
    }
    return;
  }
  if (/\/workspace\b|workspaceVolume|workspacePath|containerWorkspace/i.test(call.getText(source))) {
    return reject('Host Git must use a broker-owned mirror and linked worktree, not a container workspace.');
  }
  const argv = args && ts.isArrayLiteralExpression(args) ? args.elements : undefined;
  const first = staticToken(argv?.[0]);
  const subcommand = first === '--git-dir' || first === '-C' ? staticToken(argv?.[2]) : first;
  if (!argv || argv.some(arg => ts.isSpreadElement(arg) || staticToken(arg) === 'clone') ||
      !subcommand || !/^(?:worktree|status|diff|rev-parse|show|ls-files|ls-tree|cat-file|fetch|add|commit|push|update-ref|branch|init)$/.test(subcommand)) {
    reject('Unverified Git subcommand, argv or per-Session clone.');
  }
}

function unsafeMount(value: string): boolean {
  if (!/[:,=]/.test(value)) return false;
  if (/(?:^|[=:/,])(?:\.git|docker\.sock|postgresql|\.s\.PGSQL\.\d+)(?:$|[/:,])/i.test(value)) return true;
  return /(?:node_modules|\/deps|\/toolchain|\.npm|\/cache)(?:$|[/:,])/.test(value) &&
    (!/(?::ro|,ro|,readonly)$/.test(value) || /(?:^|[,:])rw\b/.test(value));
}

function checkSandboxFile(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  const NON_DOCKER_COMMANDS = new Set([
    'mkdir',
    'cp',
    'mv',
    'rm',
    'tar',
    'git',
    'grep',
    'rg',
    'sed',
    'awk',
    'ls',
    'chmod',
    'chown',
  ]);
  const PORT_SPEC_REGEX =
    /^(?:\d{1,3}(?:\.\d{1,3}){3}:)?\d+(?:-\d+)?(?::\d+(?:-\d+)?)?(?:\/(?:tcp|udp|sctp))?$/;

  const getStaticToken = (expr?: ts.Expression) => staticToken(expr)?.trim() ?? null;
  const reject = (at: ts.Node, reason: string) => rejectWorkspace(sourceFile, at, violations, reason);

  function visit(node: ts.Node): void {
    // 1. Docker socket bind-mount & forbidden container flags in string literals
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const val = node.text;
      const trimmed = val.trim();
      if (
        val.includes('/var/run/docker.sock') ||
        /(^|:)[^:\s]*docker\.sock(:|$)/.test(val)
      ) {
        violations.push({
          ruleId: 'A-06',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden Docker socket mount/reference "${val}" in sandbox-broker.`,
          remediation:
            'Never mount `/var/run/docker.sock` or any Docker socket into workspace containers.',
        });
      }

      if (!isInsideForbiddenConstantOrError(node)) {
        if (/^--(?:net|network)=(?!none$)|^--(?:read-only=false|dns|add-host)|^--user(?:=0|=root)/.test(trimmed)) {
          reject(node, 'Network, root user or writable root override.');
        }
        if (unsafeMount(val)) reject(node, 'Git administration, socket or writable dependency mount.');
        if (/\bgit\s+clone\b/.test(val)) reject(node, 'Use a linked worktree rather than cloning for a Session.');
        if (/\b(?:npm|pnpm|yarn)\s+(?:i|ci|install|add|run)\b/.test(val)) reject(node, 'Workspace installer or script alias.');
        const isForbiddenSingleToken =
          FORBIDDEN_CONTAINER_FLAGS.has(trimmed) ||
          /^--privileged=/i.test(trimmed) ||
          /^--publish=/i.test(trimmed) ||
          /^--publish-all=/i.test(trimmed) ||
          /^-p\d+(?:[:/-]|$)/.test(trimmed);

        if (isForbiddenSingleToken) {
          violations.push({
            ruleId: 'A-06',
            file: relFile,
            line: getLineNumber(sourceFile, node),
            message: `Forbidden insecure container flag "${val}" in sandbox-broker.`,
            remediation:
              'Use hardened non-root container flags (`--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--network=none`, zero `ports`/`PortBindings`).',
          });
        } else if (
          /\bdocker\s+(?:container\s+)?(?:run|create)\b/.test(trimmed) &&
          /(?:^|\s)(?:--privileged(?:=\S+)?|--(?:pid|net|network|userns)(?:=|\s+)host|--publish(?:=\S+)?|--publish-all(?:=\S+)?|-p(?:\s|\d)|-P(?:\s|$))/.test(
            trimmed,
          )
        ) {
          violations.push({
            ruleId: 'A-06',
            file: relFile,
            line: getLineNumber(sourceFile, node),
            message: `Forbidden insecure Docker run/create flag inside command string "${val}" in sandbox-broker.`,
            remediation:
              'Use hardened non-root container flags (`--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--network=none`, zero `ports`/`PortBindings`).',
          });
        }
      }
    }

    // 1b. Template literals constructing forbidden flags (`--privileged=${...}`, `--publish=${...}`)
    if (ts.isTemplateExpression(node) && !isInsideForbiddenConstantOrError(node)) {
      const head = node.head.text.trim();
      if (unsafeMount(node.getText(sourceFile).slice(1, -1))) reject(node, 'Unsafe interpolated mount.');
      if (/^--(?:net|network|read-only)=/.test(head)) reject(node, 'Dynamic workspace isolation flag.');
      if (
        /^--privileged=/i.test(head) ||
        /^--publish=/i.test(head) ||
        /^--publish-all=/i.test(head) ||
        /^-p(?:\d+:|$)/.test(head)
      ) {
        violations.push({
          ruleId: 'A-06',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden insecure container flag template "${head}..." in sandbox-broker.`,
          remediation:
            'Use hardened non-root container flags (`--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--network=none`, zero `ports`/`PortBindings`).',
        });
      }
    }

    // 1c. Token-by-token scan on CLI argument arrays for split host namespace pairs and `-p` / `-P` publish flags
    if (
      ts.isArrayLiteralExpression(node) &&
      !isInsideForbiddenConstantOrError(node)
    ) {
      const firstToken = getStaticToken(node.elements[0]);
      if (firstToken === 'network' && getStaticToken(node.elements[1]) === 'connect') {
        reject(node, 'Secondary Docker network attachment.');
      }
      if (firstToken === 'exec' && node.elements.some(arg => ts.isSpreadElement(arg) ||
        /^(?:git|npm|npx|pnpm|yarn|sh|bash)$/.test(path.posix.basename(staticToken(arg) ?? '')))) {
        reject(node, 'Arbitrary argv, package manager, Git or shell in workspace.');
      }
      if (firstToken === 'run' || firstToken === 'create') {
        const tokens = node.elements.map(getStaticToken);
        if (!tokens.includes('--read-only') || !tokens.some((tok, i) =>
          tok === '--network=none' || (tok === '--network' && tokens[i + 1] === 'none')) ||
          node.elements.some(ts.isSpreadElement)) {
          reject(node, 'Docker creation must explicitly isolate the network and filesystem.');
        }
      }
      const isNonDockerCmd =
        firstToken !== null && NON_DOCKER_COMMANDS.has(firstToken);

      for (let i = 0; i < node.elements.length; i++) {
        const el = node.elements[i]!;
        const tok = getStaticToken(el);
        if (tok === null) {
          continue;
        }
        const nextTok =
          i + 1 < node.elements.length
            ? getStaticToken(node.elements[i + 1])
            : null;

        if (
          ((tok === '--network' || tok === '--net') && nextTok !== 'none') ||
          ((tok === '--pid' || tok === '--userns') && nextTok === 'host')
        ) {
          violations.push({
            ruleId: 'A-06',
            file: relFile,
            line: getLineNumber(sourceFile, el),
            message: `Forbidden namespace override ${tok} in sandbox-broker.`,
            remediation:
              'Do not share host PID, network, or user namespaces with workspace containers; default to `--network=none`.',
          });
        } else if (
          tok === '-p' &&
          (!isNonDockerCmd || (nextTok !== null && PORT_SPEC_REGEX.test(nextTok)))
        ) {
          violations.push({
            ruleId: 'A-06',
            file: relFile,
            line: getLineNumber(sourceFile, el),
            message: 'Forbidden container port-publish flag "-p" in sandbox-broker.',
            remediation:
              'Workspace containers must publish zero ports (`-p`/`--publish`/`-P`/`--publish-all`/`PortBindings`).',
          });
        } else if (tok === '-P' && !isNonDockerCmd) {
          violations.push({
            ruleId: 'A-06',
            file: relFile,
            line: getLineNumber(sourceFile, el),
            message:
              'Forbidden container publish-all flag "-P" in sandbox-broker.',
            remediation:
              'Workspace containers must publish zero ports (`-p`/`--publish`/`-P`/`--publish-all`/`PortBindings`).',
          });
        }
      }
    }

    // 2. Host config object properties enabling insecure modes or PortBindings
    if (ts.isPropertyAssignment(node)) {
      const propName = getPropertyNameText(node.name);
      if ((propName === 'ReadonlyRootfs' && node.initializer.kind !== ts.SyntaxKind.TrueKeyword) ||
          (propName === 'NetworkMode' && staticToken(node.initializer) !== 'none')) {
        reject(node, 'Container requires NetworkMode none and ReadonlyRootfs true.');
      }
      if (
        propName === 'Privileged' &&
        node.initializer.kind === ts.SyntaxKind.TrueKeyword
      ) {
        violations.push({
          ruleId: 'A-06',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: 'Forbidden container spec property `Privileged: true`.',
          remediation:
            'Remove `Privileged: true`; workspace containers must run hardened non-root with `--cap-drop=ALL`.',
        });
      } else if (
        (propName === 'PidMode' || propName === 'UsernsMode') &&
        ts.isStringLiteral(node.initializer) &&
        node.initializer.text === 'host'
      ) {
        violations.push({
          ruleId: 'A-06',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden host namespace container property \`${propName}: "host"\`.`,
          remediation:
            'Do not share host PID, network, or user namespaces with workspace containers; default to `--network=none`.',
        });
      } else if (
        propName === 'PortBindings' &&
        ts.isObjectLiteralExpression(node.initializer) &&
        node.initializer.properties.length > 0
      ) {
        violations.push({
          ruleId: 'A-06',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: 'Forbidden non-empty container `PortBindings` in sandbox-broker.',
          remediation:
            'Workspace containers must publish zero `ports` / `PortBindings`.',
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function rejectTool(violations: ArchViolation[], file: string, line: number): void {
  violations.push({
    ruleId: 'A-09', file, line,
    message: 'Unverified SDK tool, schema, allowlist or database access path.',
    remediation: 'Register only the role’s typed handlers with closed schemas and an exact literal allowlist. Keep SQL private to storage-core; remove MCP and host shell tools.',
  });
}

const filterFields = { actor: 'string', repo: 'string', status: 'string', since: 'string', until: 'string' };
const directToolFields = new Map<string, Record<string, string>>([
  ['list_sessions', { ...filterFields, filters: 'object', limit: 'integer', cursor: 'string' }],
  ['get_session_events', { sessionId: 'string', afterSeq: 'integer', limit: 'integer' }],
  ['hybrid_search', { query: 'string', corpus: 'string', filters: 'object' }],
  ['save_memory', { title: 'string', content: 'string' }],
  ['request_memory_change', { action: 'string', selection: 'string' }],
]);
const brokerToolFields = new Map<string, Record<string, string>>([
  ['read_file', { path: 'string' }],
  ['apply_patch', { path: 'string', contentHash: 'string', patch: 'string' }],
  ['run_check', { checkId: 'string' }],
  ['publish_changes', {}],
]);

/** A spread, computed key or duplicate can override any earlier check. */
function literalObject(node?: ts.Expression): node is ts.ObjectLiteralExpression {
  if (!node || !ts.isObjectLiteralExpression(node)) return false;
  const keys = new Set<string>();
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return false;
    const key = getPropertyNameText(prop.name);
    if (!key || key === '__proto__' || keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

function field(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const prop = findObjectProperty(obj, name);
  return prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined;
}

function closedSchema(
  node: ts.Expression | undefined, fields: Record<string, string>, mandatory: readonly string[] = [],
): boolean {
  if (!literalObject(node)) return false;
  const type = field(node, 'type');
  const props = field(node, 'properties');
  if (!type || !ts.isStringLiteral(type) || type.text !== 'object' || !literalObject(props) ||
      field(node, 'additionalProperties')?.kind !== ts.SyntaxKind.FalseKeyword) return false;
  const required = findObjectProperty(node, 'required');
  const names = new Set<string>();
  if (required) {
    if (!ts.isPropertyAssignment(required) || !ts.isArrayLiteralExpression(required.initializer)) return false;
    for (const entry of required.initializer.elements) {
      if (!ts.isStringLiteral(entry) || names.has(entry.text) || !findObjectProperty(props, entry.text)) return false;
      names.add(entry.text);
    }
  }
  if (mandatory.some(name => !names.has(name)) ||
      node.properties.some(p => !p.name ||
        !['type', 'properties', 'additionalProperties', 'required', 'description'].includes(getPropertyNameText(p.name) ?? ''))) {
    return false;
  }
  return props.properties.every(prop => {
    if (!ts.isPropertyAssignment(prop) || !literalObject(prop.initializer)) return false;
    const key = getPropertyNameText(prop.name);
    if (!key || !Object.hasOwn(fields, key)) return false;
    if (fields[key] === 'object') return closedSchema(prop.initializer, filterFields);
    const kind = field(prop.initializer, 'type');
    return kind && ts.isStringLiteral(kind) && kind.text === fields[key];
  });
}

const mandatoryFields = new Map<string, string[]>([
  ['get_session_events', ['sessionId']],
  ['hybrid_search', ['query', 'corpus']],
  ['save_memory', ['title', 'content']],
  ['request_memory_change', ['action']],
]);

function registeredTool(node: ts.Expression): string | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) ||
      node.expression.text !== 'defineTool' || node.arguments.length !== 2) return undefined;
  const [name, config] = node.arguments;
  if (!name || !ts.isStringLiteral(name) || !literalObject(config)) return undefined;
  const brokerFields = brokerToolFields.get(name.text);
  const fields = brokerFields ?? directToolFields.get(name.text);
  const mandatory = brokerFields ? Object.keys(brokerFields) : mandatoryFields.get(name.text);
  const handler = field(config, 'handler');
  if (!fields || !closedSchema(field(config, 'parameters'), fields, mandatory) || !handler ||
      ((ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) &&
        handler.parameters.some(p => !p.type || p.type.kind === ts.SyntaxKind.AnyKeyword)) ||
      (ts.isPropertyAccessExpression(handler) && handler.name.text !== name.text) ||
      !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler) ||
        ts.isPropertyAccessExpression(handler) || (ts.isIdentifier(handler) && handler.text !== 'undefined'))) {
    return undefined;
  }
  return name.text;
}

const localTools = ['read_file', 'apply_patch', 'run_check', 'get_session_events'];
const fullTools = [...localTools, 'list_sessions', 'hybrid_search', 'publish_changes'];
// Named factories are statically inspectable without trusting a role supplied by the model.
const roleTools = new Map<string, string[]>([
  ['createLocalSession', localTools],
  ['createInteractiveSession', [...fullTools, 'request_memory_change']],
  ['createUnattendedSession', fullTools],
  ['createExtractionSession', ['save_memory']],
  ['createReviewSession', ['read_file']],
]);

function enclosingFunction(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) {
      if (p.name) return p.name.getText();
      if (ts.isVariableDeclaration(p.parent) || ts.isPropertyAssignment(p.parent)) return p.parent.name.getText();
    }
  }
  return '';
}

function checkToolCatalog(
  options: ts.ObjectLiteralExpression, file: string, source: ts.SourceFile, violations: ArchViolation[],
): void {
  const reject = (at: ts.Node) => rejectTool(violations, file, getLineNumber(source, at));
  if (!literalObject(options)) return reject(options);
  const tools = field(options, 'tools');
  // Support the nested tools.availableTools policy shape and pinned SDK's flat
  // availableTools + tools array. An explicitly empty reviewer catalog is valid.
  const nested = literalObject(tools);
  const factory = enclosingFunction(options);
  const expected = roleTools.get(factory);
  if (!expected) {
    violations.push({
      ruleId: 'A-09', file, line: getLineNumber(source, options),
      message: 'Unknown SDK role factory.',
      remediation: `Register the typed allowlist in one of: ${[...roleTools.keys()].join(', ')}.`,
    });
    return;
  }
  const allow = field(nested ? tools : options, 'availableTools');
  const registry = nested ? field(tools, 'tools') : tools;
  if (!allow || !ts.isArrayLiteralExpression(allow) ||
      (nested && findObjectProperty(options, 'availableTools'))) return reject(options);
  if (!registry && !allow.elements.length && (!nested || tools.properties.length === 1) &&
      factory === 'createReviewSession') return;
  if (!registry || !ts.isArrayLiteralExpression(registry)) return reject(options);
  const registered = new Set<string>();
  for (const tool of registry.elements) {
    const name = registeredTool(tool);
    if (!name || registered.has(name)) return reject(tool);
    registered.add(name);
  }
  if (registered.size !== expected.length || expected.some(name => !registered.has(name))) return reject(registry);
  for (const entry of allow.elements) {
    if (!ts.isStringLiteral(entry) || !registered.delete(entry.text)) return reject(entry);
  }
  if (registered.size) reject(allow);
}

function checkSdkClientFile(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  function validateSessionOptions(
    callNode: ts.CallExpression,
    methodName: string,
    optionsNode: ts.ObjectLiteralExpression | undefined,
  ): void {
    const line = getLineNumber(sourceFile, callNode);
    if (!optionsNode) {
      rejectTool(violations, relFile, line);
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line,
        message: `SDK \`${methodName}()\` call is missing explicit options object with \`tools.availableTools\` and \`systemMessage: { mode: "replace", content }\`.`,
        remediation:
          'Pass `{ tools: { availableTools: [...] }, systemMessage: { mode: "replace", content } }` on every SDK session creation.',
      });
      return;
    }

    checkToolCatalog(optionsNode, relFile, sourceFile, violations);
    // Check tools.availableTools
    const toolsProp = findObjectProperty(optionsNode, 'tools');
    let hasAvailableTools = Boolean(findObjectProperty(optionsNode, 'availableTools'));
    if (
      toolsProp &&
      ts.isPropertyAssignment(toolsProp) &&
      ts.isObjectLiteralExpression(toolsProp.initializer)
    ) {
      hasAvailableTools = Boolean(
        findObjectProperty(toolsProp.initializer, 'availableTools'),
      );
    }
    if (!hasAvailableTools) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line,
        message: `SDK \`${methodName}()\` call omits explicit session-level \`tools.availableTools\` allowlist.`,
        remediation:
          'Pass an explicit `tools: { availableTools: [...] }` allowlist on every SDK session call (`tools.availableTools`).',
      });
    }

    // Check systemMessage: { mode: "replace", content } (fail-closed inline object literal)
    const sysMsgProp = findObjectProperty(optionsNode, 'systemMessage');
    if (!sysMsgProp) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line,
        message: `SDK \`${methodName}()\` call omits \`systemMessage\`.`,
        remediation:
          'Pass `systemMessage: { mode: "replace", content }` backed by versioned prompts in `src/orchestrator/prompts.ts` on every SDK creation.',
      });
      return;
    }

    if (
      !ts.isPropertyAssignment(sysMsgProp) ||
      !ts.isObjectLiteralExpression(sysMsgProp.initializer)
    ) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line: getLineNumber(sourceFile, sysMsgProp),
        message: `SDK \`${methodName}()\` \`systemMessage\` must be an inline object literal \`{ mode: "replace", content }\` so \`mode: "replace"\` can be statically verified.`,
        remediation:
          'Pass an inline literal `systemMessage: { mode: "replace", content }` backed by versioned prompts in `src/orchestrator/prompts.ts` (do not use shorthand `{ systemMessage }`, variables, or helper calls).',
      });
      return;
    }

    const hasSpread = sysMsgProp.initializer.properties.some((prop) =>
      ts.isSpreadAssignment(prop),
    );
    if (hasSpread) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line: getLineNumber(sourceFile, sysMsgProp),
        message: `SDK \`${methodName}()\` \`systemMessage\` must not use object spread; \`mode: "replace"\` must be statically verifiable.`,
        remediation:
          'Pass an explicit inline literal `systemMessage: { mode: "replace", content }` without object spread.',
      });
    }

    const modeProp = findObjectProperty(sysMsgProp.initializer, 'mode');
    const contentProp = findObjectProperty(sysMsgProp.initializer, 'content');

    let modeValue: string | null = null;
    if (
      modeProp &&
      ts.isPropertyAssignment(modeProp) &&
      (ts.isStringLiteral(modeProp.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(modeProp.initializer))
    ) {
      modeValue = modeProp.initializer.text;
    }

    if (modeValue !== 'replace') {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line: getLineNumber(sourceFile, modeProp ?? sysMsgProp),
        message: `SDK \`${methodName}()\` call passes invalid \`systemMessage.mode\` (${modeValue ?? 'missing'}); only \`mode: "replace"\` is permitted.`,
        remediation:
          'Set `systemMessage: { mode: "replace", content }` (never `mode: "append"` or omitted `systemMessage`).',
      });
    }

    if (!contentProp) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line: getLineNumber(sourceFile, sysMsgProp),
        message: `SDK \`${methodName}()\` \`systemMessage\` is missing \`content\`.`,
        remediation:
          'Provide custom versioned prompt `content` in `systemMessage: { mode: "replace", content }`.',
      });
    }
  }

  function visit(node: ts.Node): void {
    // Forbid referencing default "coding-agent" prompt
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === 'coding-agent' &&
      !isInsideForbiddenConstantOrError(node)
    ) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line: getLineNumber(sourceFile, node),
        message: 'Forbidden reference to SDK default `"coding-agent"` prompt.',
        remediation:
          'Use custom versioned prompts in `src/orchestrator/prompts.ts` with `systemMessage: { mode: "replace", content }`.',
      });
    }

    // Check new CopilotClient({ mode: "empty", ... })
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'CopilotClient'
    ) {
      const firstArg = node.arguments?.[0];
      const options = literalObject(firstArg) ? firstArg : undefined;
      const mode = options && field(options, 'mode');
      const connection = options && field(options, 'connection');
      const stdio = connection
        ? ts.isCallExpression(connection) && connection.expression.getText(sourceFile) === 'RuntimeConnection.forStdio'
        : options && field(options, 'useStdio')?.kind === ts.SyntaxKind.TrueKeyword;
      if (!mode || !ts.isStringLiteral(mode) || mode.text !== 'empty' || !stdio) {
        violations.push({
          ruleId: 'A-07',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: '`new CopilotClient(...)` must explicitly configure `mode: "empty"` and spawned stdio.',
          remediation:
            'Construct `new CopilotClient({ mode: "empty", ... })` per isolated `COPILOT_HOME/<github_user_id>` with explicit spawned stdio transport.',
        });
      }
    }

    if (ts.isCallExpression(node)) {
      const methodName = callName(node);
      const fail = (message: string, remediation: string) => violations.push({
        ruleId: 'A-07', file: relFile, line: getLineNumber(sourceFile, node), message, remediation,
      });
      if (methodName === 'resumeSession' || methodName === 'resume') {
        fail('Persisted SDK resume is forbidden.', 'Reuse the live instance; never resume from SDK checkpoints.');
      }
      if (methodName === 'createSession' && /followUp|runUserTurn|sendMessage/i.test(enclosingFunction(node))) {
        fail('Fresh SDK creation in a follow-up entrypoint.', 'Reuse the live instance; rebuild through a dedicated factory only on invalidation.');
      }
      if (['on', 'onEvent', 'setTools', 'rebind'].includes(methodName)) {
        const arg = node.arguments.at(-1);
        const body = arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) ? arg.body : arg;
        const fence = body && ts.isCallExpression(body) && body.arguments[0];
        if (!fence || !ts.isIdentifier(fence) || !hasFrozenFence(node, fence.text) ||
            /\bcurrent(?:Lease|Generation|Actor|Scope)\b/i.test(node.getText())) {
          fail('Unfenced SDK callback or tool replacement.', 'Close over a frozen generation lease, actor and scope; never read a mutable current lease.');
        }
      }
      if (
        methodName === 'createSession' ||
        methodName === 'resumeSession' ||
        methodName === 'resume'
      ) {
        const objectArg = [...node.arguments]
          .reverse()
          .find((arg): arg is ts.ObjectLiteralExpression =>
            ts.isObjectLiteralExpression(arg),
          );
        validateSessionOptions(node, methodName, objectArg);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function hasFrozenFence(at: ts.Node, name: string): boolean {
  for (let scope = at.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (statement.end > at.pos || !ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        if (decl.name.getText() !== name) continue;
        const init = decl.initializer;
        if (!(statement.declarationList.flags & ts.NodeFlags.Const) || !init || !ts.isCallExpression(init) ||
            init.expression.getText() !== 'Object.freeze') return false;
        const fields = init.arguments[0];
        return literalObject(fields) && ['lease', 'actor', 'scope'].every(key => findObjectProperty(fields, key));
      }
    }
  }
  return false;
}

function checkWebFile(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  function visit(node: ts.Node): void {
    // 1. dangerouslySetInnerHTML
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      getPropertyNameText(node.name) === 'dangerouslySetInnerHTML'
    ) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: getLineNumber(sourceFile, node),
        message: 'Forbidden raw HTML bypass `dangerouslySetInnerHTML` in http-web-api.',
        remediation:
          'Remove raw HTML bypass; render sanitized Markdown and escaped text only.',
      });
    }

    // 2. .innerHTML = / .outerHTML =
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      (node.left.name.text === 'innerHTML' || node.left.name.text === 'outerHTML')
    ) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: getLineNumber(sourceFile, node),
        message: `Forbidden raw HTML DOM assignment \`.${node.left.name.text} =\` in http-web-api.`,
        remediation:
          'Use `textContent` or sanitized DOM construction; never assign raw HTML strings.',
      });
    }

    // 3. document.write / insertAdjacentHTML
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const method = node.expression.name.text;
      if (
        method === 'insertAdjacentHTML' ||
        ((method === 'write' || method === 'writeln') &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'document')
      ) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden raw HTML injection call \`${method}()\` in http-web-api.`,
          remediation:
            'Remove raw HTML bypass; render sanitized Markdown and escaped text only.',
        });
      }
    }

    // 4. Markdown raw HTML options: { html: true }, { allowDangerousHtml: true }, { sanitize: false }
    if (ts.isPropertyAssignment(node)) {
      const propName = getPropertyNameText(node.name);
      if (
        (propName === 'html' || propName === 'allowDangerousHtml') &&
        node.initializer.kind === ts.SyntaxKind.TrueKeyword
      ) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden Markdown raw HTML option \`${propName}: true\` in http-web-api.`,
          remediation:
            'Keep raw HTML disabled in Markdown rendering (`html: false`) and sanitize all URLs.',
        });
      } else if (
        propName === 'sanitize' &&
        node.initializer.kind === ts.SyntaxKind.FalseKeyword
      ) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: 'Forbidden option `sanitize: false` in http-web-api.',
          remediation:
            'Keep HTML/Markdown sanitization enabled at all times in `src/web/`.',
        });
      }
    }

    // 5. Legacy Archon UI tabs in src/web/
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const lower = node.text.trim().toLowerCase();
      if (LEGACY_ARCHON_DOMAINS.has(lower)) {
        violations.push({
          ruleId: 'A-03',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden legacy Archon UI tab/domain identifier "${node.text}" in http-web-api.`,
          remediation:
            'Remove legacy non-session tabs/domains; Archon-Lite exposes a single-tab Session UI only.',
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (true) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    } else if (
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

function checkProcessEnvAccess(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
  policy: RepositoryPolicy,
): void {
  const stringConsts = new Map<string, string>();
  const globalAliases = new Set<string>(['globalThis', 'global']);
  const processAliases = new Set<string>(['process']);

  const evalStaticString = (expr: ts.Expression): string | null => {
    const unwrapped = unwrapExpression(expr);
    if (
      ts.isStringLiteral(unwrapped) ||
      ts.isNoSubstitutionTemplateLiteral(unwrapped)
    ) {
      return unwrapped.text;
    }
    if (ts.isIdentifier(unwrapped)) {
      return stringConsts.get(unwrapped.text) ?? null;
    }
    if (
      ts.isBinaryExpression(unwrapped) &&
      unwrapped.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = evalStaticString(unwrapped.left);
      const right = evalStaticString(unwrapped.right);
      if (left !== null && right !== null) {
        return left + right;
      }
      return null;
    }
    if (ts.isTemplateExpression(unwrapped)) {
      let combined = unwrapped.head.text;
      for (const span of unwrapped.templateSpans) {
        const part = evalStaticString(span.expression);
        if (part === null) {
          return null;
        }
        combined += part + span.literal.text;
      }
      return combined;
    }
    return null;
  };

  const isGlobalExpr = (expr: ts.Expression): boolean => {
    const unwrapped = unwrapExpression(expr);
    return ts.isIdentifier(unwrapped) && globalAliases.has(unwrapped.text);
  };

  const isProcessExpr = (expr: ts.Expression): boolean => {
    const unwrapped = unwrapExpression(expr);
    if (ts.isIdentifier(unwrapped) && processAliases.has(unwrapped.text)) {
      return true;
    }
    if (
      ts.isPropertyAccessExpression(unwrapped) &&
      isGlobalExpr(unwrapped.expression) &&
      unwrapped.name.text === 'process'
    ) {
      return true;
    }
    if (
      ts.isElementAccessExpression(unwrapped) &&
      isGlobalExpr(unwrapped.expression) &&
      evalStaticString(unwrapped.argumentExpression) === 'process'
    ) {
      return true;
    }
    if (
      ts.isCallExpression(unwrapped) &&
      ts.isIdentifier(unwrapped.expression) &&
      unwrapped.expression.text === 'require' &&
      unwrapped.arguments.length >= 1
    ) {
      const reqSpec = evalStaticString(unwrapped.arguments[0]!);
      if (reqSpec === 'process' || reqSpec === 'node:process') {
        return true;
      }
    }
    return false;
  };

  // Pass 1: inspect `import ... from 'node:process' | 'process'`
  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      (stmt.moduleSpecifier.text === 'process' ||
        stmt.moduleSpecifier.text === 'node:process') &&
      stmt.importClause
    ) {
      if (stmt.importClause.name) {
        processAliases.add(stmt.importClause.name.text);
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        processAliases.add(bindings.name.text);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          const importedName = el.propertyName?.text ?? el.name.text;
          if (importedName === 'env') {
            violations.push({
              ruleId: 'A-01',
              file: relFile,
              line: getLineNumber(sourceFile, el),
              message:
                'Direct `env` import from `node:process` outside `daemon-app` (`src/app/`).',
              remediation:
                'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
            });
          }
        }
      }
    }
  }

  // Pass 2: resolve local string constants and global/process variable aliases (fixed point)
  const varDecls: ts.VariableDeclaration[] = [];
  const collectVarDecls = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      varDecls.push(node);
    }
    ts.forEachChild(node, collectVarDecls);
  };
  collectVarDecls(sourceFile);

  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const decl of varDecls) {
      if (!decl.initializer) {
        continue;
      }
      if (ts.isIdentifier(decl.name)) {
        const varName = decl.name.text;
        const staticStr = evalStaticString(decl.initializer);
        if (staticStr !== null && !stringConsts.has(varName)) {
          stringConsts.set(varName, staticStr);
          changed = true;
        }
        if (isGlobalExpr(decl.initializer) && !globalAliases.has(varName)) {
          globalAliases.add(varName);
          changed = true;
        }
        if (isProcessExpr(decl.initializer) && !processAliases.has(varName)) {
          processAliases.add(varName);
          changed = true;
        }
      } else if (
        ts.isObjectBindingPattern(decl.name) &&
        isGlobalExpr(decl.initializer)
      ) {
        for (const el of decl.name.elements) {
          const propKey = el.propertyName
            ? ts.isIdentifier(el.propertyName)
              ? el.propertyName.text
              : ts.isStringLiteral(el.propertyName)
                ? el.propertyName.text
                : ts.isComputedPropertyName(el.propertyName)
                  ? evalStaticString(el.propertyName.expression)
                  : null
            : ts.isIdentifier(el.name)
              ? el.name.text
              : null;
          if (
            propKey === 'process' &&
            ts.isIdentifier(el.name) &&
            !processAliases.has(el.name.text)
          ) {
            processAliases.add(el.name.text);
            changed = true;
          }
        }
      }
    }
    if (!changed) {
      break;
    }
  }

  const bindingReadsEnv = (pattern: ts.ObjectBindingPattern): boolean => {
    for (const el of pattern.elements) {
      if (!el.propertyName) {
        if (ts.isIdentifier(el.name) && el.name.text === 'env') {
          return true;
        }
      } else if (
        ts.isIdentifier(el.propertyName) &&
        el.propertyName.text === 'env'
      ) {
        return true;
      } else if (
        ts.isStringLiteral(el.propertyName) &&
        el.propertyName.text === 'env'
      ) {
        return true;
      } else if (ts.isComputedPropertyName(el.propertyName)) {
        const k = evalStaticString(el.propertyName.expression);
        if (k === 'env' || k === null) {
          return true;
        }
      }
    }
    return false;
  };

  // Pass 3: walk AST for dot access, bracket access, destructuring, and reflective reads
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && callName(node) === 'loadConfig') {
      if (relFile.startsWith('src/app/') && !policy.configRead && node.arguments.length === 1 &&
          node.arguments[0]?.getText(sourceFile) === 'process.env') {
        policy.configRead = true;
        return;
      }
      violations.push({
        ruleId: 'A-01', file: relFile, line: getLineNumber(sourceFile, node),
        message: 'Misplaced or repeated configuration read.',
        remediation: 'Invoke loadConfig(process.env) once in daemon-app, then inject typed slices.',
      });
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'env' &&
      isProcessExpr(node.expression)
    ) {
      violations.push({
        ruleId: 'A-01',
        file: relFile,
        line: getLineNumber(sourceFile, node),
        message: 'Direct `process.env` read outside the single configuration call.',
        remediation:
          'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
      });
    } else if (
      ts.isElementAccessExpression(node) &&
      isProcessExpr(node.expression)
    ) {
      const key = evalStaticString(node.argumentExpression);
      if (key === 'env' || key === null) {
        violations.push({
          ruleId: 'A-01',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message:
            key === 'env'
              ? 'Direct `process["env"]` bracket read outside `daemon-app` (`src/app/`).'
              : 'Dynamic bracket property access on `process` outside `daemon-app` (`src/app/`).',
          remediation:
            'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
        });
      }
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer
    ) {
      if (isProcessExpr(node.initializer) && bindingReadsEnv(node.name)) {
        violations.push({
          ruleId: 'A-01',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message:
            'Direct `process.env` destructuring outside `daemon-app` (`src/app/`).',
          remediation:
            'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
        });
      } else if (isGlobalExpr(node.initializer)) {
        for (const el of node.name.elements) {
          const propKey = el.propertyName
            ? ts.isIdentifier(el.propertyName)
              ? el.propertyName.text
              : ts.isStringLiteral(el.propertyName)
                ? el.propertyName.text
                : ts.isComputedPropertyName(el.propertyName)
                  ? evalStaticString(el.propertyName.expression)
                  : null
            : ts.isIdentifier(el.name)
              ? el.name.text
              : null;
          if (
            propKey === 'process' &&
            ts.isObjectBindingPattern(el.name) &&
            bindingReadsEnv(el.name)
          ) {
            violations.push({
              ruleId: 'A-01',
              file: relFile,
              line: getLineNumber(sourceFile, el),
              message:
                'Direct `globalThis.process.env` destructuring outside `daemon-app` (`src/app/`).',
              remediation:
                'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
            });
          }
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      ((node.expression.expression.text === 'Reflect' &&
        node.expression.name.text === 'get') ||
        (node.expression.expression.text === 'Object' &&
          node.expression.name.text === 'getOwnPropertyDescriptor')) &&
      node.arguments.length >= 2 &&
      isProcessExpr(node.arguments[0]!)
    ) {
      const key = evalStaticString(node.arguments[1]!);
      if (key === 'env' || key === null) {
        violations.push({
          ruleId: 'A-01',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message:
            'Reflective `process.env` read outside `daemon-app` (`src/app/`).',
          remediation:
            'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
        });
      }
    }

    ts.forEachChild(node, walk);
  };

  walk(sourceFile);
}

// Retirement owners add their ID here when the corresponding live surfaces
// disappear. Fixtures exercise exactly the same checks before each transition.
type Transition = 'T-08' | 'T-09' | 'T-10' | 'T-11';
const activeRetirements: readonly Transition[] = [];
const retirements: readonly [Transition, ArchRuleId, RegExp][] = [
  ['T-08', 'A-11', /\b(?:clockFor|(?:get|put)?HttpCacheEntry|github_http_cache)\b/i],
  ['T-08', 'A-10', /\b(?:embedding_quarantined_at|embeddingQuarantinedAt)\b/i],
  ['T-09', 'A-09', /\b(?:(?:save|update|archive)Candidate|Candidate(?:Turn|Receipt|Transactions|CommitUnconfirmedError)|taintTurn|(?:approve|edit|archive|create|get)Memory|listMemories|listMemoryRevisions)\b/],
  ['T-09', 'A-10', /\bincludeCandidates\b/],
  ['T-10', 'A-11', /\b(?:recordPrObservation|PrObservation(?:Input|Record)|enqueueDelivery|EnqueueDeliveryInput|pr_observations)\b/],
  ['T-11', 'A-11', /\b(?:claimDueWakeTimers|WakeTimerRecord|wake_timers)\b/],
];

function checkSearchSql(sql: string, file: string, line: number, violations: ArchViolation[]): void {
  if (/\bvector\s*\(\s*(?!1024\s*\))\d+\s*\)/i.test(sql) ||
      (file.endsWith('/search.ts') &&
        /\bfrom\s+(?:public\.)?memories\b[^;]*\bstatus\s*(?:=\s*|in\s*\([^);]*)'(?:candidate|archived|quarantined|remediated)'/i.test(sql))) {
    violations.push({
      ruleId: 'A-10', file, line, message: 'Incompatible search vector or ineligible Memory query.',
      remediation: 'Use vector(1024) and query only scoped active Memory in search.',
    });
  }
}

function objectMembers(node: ts.InterfaceDeclaration | ts.TypeLiteralNode): string[] {
  return node.members.map(m => m.name && getPropertyNameText(m.name) || '');
}

function validRevisionChange(type: ts.TypeNode): boolean {
  const variants = ts.isUnionTypeNode(type) ? type.types : [type];
  return variants.every(variant => {
    if (!ts.isTypeLiteralNode(variant)) return false;
    const action = variant.members.find(m => m.name && getPropertyNameText(m.name) === 'action');
    if (action && ts.isPropertySignature(action) && action.type && ts.isLiteralTypeNode(action.type) &&
        ts.isStringLiteral(action.type.literal) && action.type.literal.text === 'add') return true;
    const expected = variant.members.find(m => m.name && getPropertyNameText(m.name) === 'expected');
    if (!expected || !ts.isPropertySignature(expected) || expected.questionToken ||
        !expected.type || !ts.isTypeLiteralNode(expected.type)) return false;
    const members = expected.type.members;
    return ['memoryId', 'revision', 'revisionDigest'].every(key => members.some(m =>
      ts.isPropertySignature(m) && !m.questionToken && getPropertyNameText(m.name) === key &&
      m.type?.kind === (key === 'revision' ? ts.SyntaxKind.NumberKeyword : ts.SyntaxKind.StringKeyword)));
  });
}

function immediatelyFenced(call: ts.CallExpression): boolean {
  // A single awaited write, not a batch, nested callback or loop body.
  if (!ts.isAwaitExpression(call.parent)) return false;
  const statement = call.parent.parent;
  if (!ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) return false;
  const statements = statement.parent.statements;
  const before = statements[statements.indexOf(statement) - 1];
  if (!before || !ts.isExpressionStatement(before) || !ts.isAwaitExpression(before.expression)) return false;
  const dispatch = before.expression.expression;
  return ts.isCallExpression(dispatch) && callName(dispatch) === 'assertGenerationAndRecordDispatch' &&
    dispatch.arguments.length === 2 && dispatch.arguments[1]!.getText() === call.arguments[0]?.getText();
}

function checkPublication(node: ts.Node, source: ts.SourceFile, violations: ArchViolation[]): void {
  const file = source.fileName;
  const reject = (message: string) => violations.push({
    ruleId: 'A-08', file, line: getLineNumber(source, node), message,
    remediation: 'Separate both reviewer results from trusted run evidence, require human approval and fence each broker write with assertGenerationAndRecordDispatch.',
  });
  if (ts.isTypeAliasDeclaration(node) && node.name.text === 'ReviewerRole') {
    const roles = ts.isUnionTypeNode(node.type) ? node.type.types.map(t =>
      ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) ? t.literal.text : '') : [];
    if (roles.sort().join(',') !== 'code-reviewer,security-reviewer') reject('Require exactly two publication roles.');
  }
  if (ts.isVariableDeclaration(node) && /^(?:publicationRoles|reviewerRoles|REVIEWER_ROLES)$/.test(node.name.getText())) {
    const value = node.initializer && unwrapExpression(node.initializer);
    const roles = value && ts.isNewExpression(value) ? value.arguments?.[0] : value;
    if (!roles || !ts.isArrayLiteralExpression(roles) ||
        roles.elements.map(staticToken).sort().join(',') !== 'code-reviewer,security-reviewer') {
      reject('Publication requires both independent reviewers.');
    }
  }
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
    const shape = ts.isInterfaceDeclaration(node) ? node : node.type;
    const fields = ts.isInterfaceDeclaration(shape) || ts.isTypeLiteralNode(shape) ? objectMembers(shape) : [];
    if (/^Review(?:er)?Result$/.test(node.name.text) &&
        (fields.sort().join(',') !== 'findings,verdict' || (ts.isInterfaceDeclaration(node) && node.heritageClauses))) {
      reject('Reviewer output may supply only verdict and findings.');
    }
    if (node.name.text === 'TrustedReviewRun' && (/\?|\b(?:any|unknown)\b/.test(shape.getText()) || ![
      'manifestDigest', 'role', 'runId', 'promptVersion', 'promptHash', 'actualModel', 'completedAt', 'coverage',
    ].every(key => fields.includes(key)))) reject('Incomplete trusted review evidence.');
    if (node.name.text === 'BrokerStorePort' && fields.some(name =>
      !['assertGenerationAndRecordDispatch', 'serializeStopAgainstDispatch', 'appendAuditLog'].includes(name))) {
      reject('Extra broker operation API.');
    }
  }
  if (ts.isFunctionLike(node) && node.name?.getText() === 'submitPublishApproval' &&
      !/^humanActor\s*:\s*HumanActor$/.test(node.parameters[1]?.getText() ?? '')) {
    reject('Publication approval needs a human actor.');
  }
  if (ts.isIdentifier(node) && /^(?:record|replay|begin|complete|list|save|get)(?:Broker|Publication|External)?Operations?$/.test(node.text)) {
    reject('Operation journal or replay API.');
  }
  if (!ts.isCallExpression(node)) return;
  const name = callName(node);
  const tool = staticToken(node.arguments[0]);
  if (name === 'defineTool' && tool && /approv|override|push|merge|review|operation/.test(tool)) {
    reject('Model tools cannot authorize publication.');
  }
  const request = name === 'request' || name === 'requestJson';
  const options = node.arguments[request ? 0 : 1];
  const method = literalObject(options) ? staticToken(field(options, 'method')) : undefined;
  const readOnlyFetch = !options || (literalObject(options) &&
    (!findObjectProperty(options, 'method') || /^(GET|HEAD)$/i.test(method ?? '')));
  const write = /^(?:createComment|createPullRequest|updateRef|pushBranch|mergePullRequest|post|patch|put|delete)$/.test(name) &&
    /(?:github|octokit|apiClient|gitHubClient)\b/i.test(node.expression.getText()) ||
    (request && method !== 'GET') ||
    (name === 'fetch' && !readOnlyFetch && !/^src\/(?:auth|search|shared)\//.test(file)) ||
    (tool === 'git' && options && ts.isArrayLiteralExpression(options) && options.elements.some(e => staticToken(e) === 'push'));
  if (write && (!file.startsWith('src/sandbox/') || !immediatelyFenced(node))) {
    reject('External write outside a single fenced broker dispatch.');
  }
}

function checkDomainBoundaries(node: ts.Node, source: ts.SourceFile, violations: ArchViolation[], policy: RepositoryPolicy): void {
  const file = source.fileName;
  const dir = file.split('/')[1];
  const report = (ruleId: ArchRuleId, message: string, remediation: string) => violations.push({
    ruleId, file, line: getLineNumber(source, node), message, remediation,
  });
  const memory = (message: string) => report('A-09', message,
    'Use scoped conversational Memory changes with exact revision CAS; keep extraction private and automatic.');
  const search = (message: string) => report('A-10', message,
    'Use unifiedSearch for scoped search, Sessions only for humans, vector(1024) and transient provider cooldowns.');
  const clock = (message: string) => report('A-11', message,
    'Use typed atomic poll and delayed deliveries, observational GET validators only, and debit only at Session admission.');

  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
    for (const [owner, rule, pattern] of retirements) {
      if (policy.retired.has(owner) && pattern.test(node.text)) {
        report(rule, `Retired ${owner} API or SQL reference.`, `Remove the retired ${owner} authority from live code and ports.`);
      }
    }
  }
  if (ts.isTypeAliasDeclaration(node) && node.name.text === 'MemoryChange' && !validRevisionChange(node.type)) {
    memory('Updates and deletes require expected memoryId, revision and revisionDigest.');
  }
  if (ts.isInterfaceDeclaration(node) && node.name.text === 'EmbeddingProvider' &&
      (!node.members.some(m => ts.isMethodSignature(m) && m.parameters.length && m.type) || /\bany\b/.test(node.getText()))) {
    search('Untyped embedding provider boundary.');
  }
  if (dir === 'web' && (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      getPropertyNameText(node.name) === 'corpus' &&
      (!ts.isPropertyAssignment(node) || staticToken(node.initializer) !== 'sessions')) search('Unsafe human corpus selector.');
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
    if (dir === 'web' && /(?:^|\/)(?:memor(?:y|ies)|extract(?:ion)?)(?:[-_/?#\s]|$)/i.test(node.text)) {
      memory('Direct Memory route, extraction trigger or queue.');
    }
    if (dir === 'storage') {
      checkSearchSql(node.text, file, getLineNumber(source, node), violations);
      if (file.endsWith('/clock.ts') && /\b(?:autonomy_consumed|autonomy_budget)\s*=/i.test(node.text)) {
        clock('Clock SQL must not charge admission.');
      }
    }
  }
  if (ts.isIdentifier(node)) {
    if (/^(?:set|persist|save|store)Embedding(?:Cooldown|Quarantine)/i.test(node.text) && (dir === 'storage' || dir === 'shared')) {
      search('Persistent embedding cooldown setter.');
    }
    if (dir === 'orchestrator' && /^(?:search(?:Memories|SearchableMessages)Lexical|search_(?:sessions|memory)_lexical)$/.test(node.text)) {
      search('Lexical SDK bypass.');
    }
    if (/^(?:debit|charge|consume)AutonomyBudget$/.test(node.text) && file !== 'src/storage/sessions.ts') {
      clock('Budget debit outside Session admission.');
    }
  }
  if ((ts.isPropertyAssignment(node) || ts.isPropertySignature(node)) && getPropertyNameText(node.name) === 'dimensions') {
    const value = ts.isPropertyAssignment(node) ? node.initializer : node.type;
    if (value && /^\d+$/.test(value.getText()) && value.getText() !== '1024') search('Alternate embedding dimension.');
  }
  if (ts.isMethodSignature(node) && /^(commitPoll|scheduleWakeTimer|claimDueDeliveries|admitAutonomousTurnWithBudget)$/.test(node.name.getText())) {
    if (!node.type || !node.parameters.length || node.parameters.some(p => !p.type) || /\b(any|unknown)\b/.test(node.getText())) {
      clock('Untyped clock or admission port.');
    }
  }
  if (!ts.isCallExpression(node)) return;
  const method = callName(node);
  if (dir === 'web' && method === 'unifiedSearch') {
    const options = node.arguments[3];
    if (!literalObject(options) || staticToken(field(options, 'corpus')) !== 'sessions') search('Unbound human corpus.');
  }
  if ((/extract/i.test(file) || /extract/i.test(enclosingFunction(node))) &&
      /^(?:appendSessionEvent|saveTranscript|writeTranscript|persistTranscript)$/.test(method)) {
    memory('Extraction transcript writer.');
  }
  if (dir !== 'shared' && node.arguments.some(arg => ts.isObjectLiteralExpression(arg) &&
      /\b(?:etag|ifNoneMatch|if-none-match|ifModifiedSince|if-modified-since)\b/i.test(arg.getText()))) {
    const options = node.arguments[0];
    const read = /^get$/i.test(method) || (/^request(?:Json)?$/.test(method) &&
      literalObject(options) && staticToken(field(options, 'method')) === 'GET');
    if (dir !== 'pr-clock' || !read) clock('HTTP validators outside observational reads.');
  }
}

function checkSrcTypeScriptFile(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
  policy: RepositoryPolicy,
): void {
  const parts = relFile.split('/');
  const sourceDir = parts[1];
  if (!sourceDir) {
    return;
  }

  // Check top-level component directory validity (A-01 / A-03)
  if (!Object.hasOwn(COMPONENT_NAMES, sourceDir)) {
    if (LEGACY_ARCHON_DOMAINS.has(sourceDir.toLowerCase())) {
      violations.push({
        ruleId: 'A-03',
        file: relFile,
        line: 1,
        message: `Forbidden legacy Archon domain directory "src/${sourceDir}/".`,
        remediation:
          'Remove legacy non-session module; Archon-Lite is strictly sessions-only.',
      });
    } else {
      violations.push({
        ruleId: 'A-01',
        file: relFile,
        line: 1,
        message: `Unknown component directory "src/${sourceDir}/" outside the 11-component architecture.`,
        remediation:
          'Place code only inside the 11 designated component directories defined in `docs/design-docs/design.md`.',
      });
    }
    return;
  }

  const content = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const sourceFile = ts.createSourceFile(
    relFile,
    content,
    ts.ScriptTarget.Latest,
    true,
  );

  // Check imports
  const extractedImports = extractImports(sourceFile);
  for (const imp of extractedImports) {
    const spec = imp.specifier;
    if (/^(?:src\/|@\/|#|file:|\/|[A-Za-z]:[\\/])/.test(spec)) violations.push({
      ruleId: 'A-01', file: relFile, line: imp.line, message: 'Unresolved alias or absolute import.',
      remediation: `Use relative component barrels per the ${matrix}.`,
    });

    // A-02: forbidden cloud / K8s / native DB packages
    if (isForbiddenPackage(spec)) {
      violations.push({
        ruleId: 'A-02',
        file: relFile,
        line: imp.line,
        message: `Forbidden package import "${spec}" in ${relFile}.`,
        remediation: getForbiddenPackageRemediation(spec),
      });
      continue;
    }

    // A-05 (+ A-09 for SDK tools): pg package isolation
    if (isPgPackage(spec) && sourceDir !== 'storage') {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: imp.line,
        message: `Forbidden direct \`pg\` import "${spec}" outside \`src/storage/\`.`,
        remediation:
          'Keep all `pg` imports and pools strictly private inside `storage-core` (`src/storage/`) behind typed domain repository ports.',
      });
      if (sourceDir === 'orchestrator') {
        rejectTool(violations, relFile, imp.line);
      }
      continue;
    }

    if (sourceDir === 'session' && isCopilotSdkPackage(spec)) {
      violations.push({
        ruleId: 'A-01', file: relFile, line: imp.line,
        message: 'Session projection boundary violation.',
        remediation: `Keep the SDK in orchestrator; use the Session barrel per the ${matrix}.`,
      });
    }
    if (/mcp|genai-toolbox/i.test(spec)) rejectTool(violations, relFile, imp.line);

    // A-07: @github/copilot-sdk isolation under src/
    if (isCopilotSdkPackage(spec) && relFile !== 'src/orchestrator/sdk-client.ts') {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line: imp.line,
        message: `Forbidden \`@github/copilot-sdk\` import outside \`src/orchestrator/sdk-client.ts\`.`,
        remediation:
          'Under `src/`, import `@github/copilot-sdk` ONLY from `src/orchestrator/sdk-client.ts` (disposable live probes under `tests/spikes/` outside `src/` are permitted).',
      });
      continue;
    }

    // A-01: cross-component relative imports
    if (spec.startsWith('.')) {
      const resolved = toPosix(
        path.normalize(path.join(path.dirname(relFile), spec)),
      );
      if (!resolved.startsWith('src/')) {
        violations.push({
          ruleId: 'A-01', file: relFile, line: imp.line, message: 'Import escapes src/.',
          remediation: `Use an owned component barrel in the ${matrix}.`,
        });
        if (resolved.startsWith('docker/')) rejectWorkspace(sourceFile, imp.node, violations, 'Operator-only workspace asset import.');
      } else {
        const targetParts = resolved.split('/');
        const targetDir = targetParts[1];
        if (targetDir && targetDir !== sourceDir) {
          policy.imports.push({ from: sourceDir, to: targetDir, file: relFile, line: imp.line });
          if (targetDir === 'shared' && sourceDir !== 'app') {
            for (const [consumer, port] of Object.entries(INJECTED_PORTS)) {
              const provider = port === 'AuthWebPort' ? 'auth' : 'storage';
              if (sourceDir !== consumer && sourceDir !== provider && new RegExp(`\\b${port}\\b`).test(imp.node.getText())) {
                violations.push({
                  ruleId: 'A-01', file: relFile, line: imp.line, message: `Wrong consumer of ${port}.`,
                  remediation: `Inject ${port} only into ${consumer} via daemon-app; call the service barrel elsewhere.`,
                });
              }
            }
          }
          if (sourceDir === 'memory' && targetDir === 'search') violations.push({
            ruleId: 'A-10', file: relFile, line: imp.line, message: 'Memory imports search.',
            remediation: 'Inject a search indexing nudge rather than importing search.',
          });
          const remainder = targetParts.slice(2).join('/');
          const isBarrel =
            remainder === '' ||
            remainder === 'index' ||
            remainder === 'index.ts' ||
            remainder === 'index.js';

          if (!isBarrel && targetDir in COMPONENT_NAMES) {
            violations.push({
              ruleId: 'A-01',
              file: relFile,
              line: imp.line,
              message: `Deep cross-component import "${spec}" bypasses \`src/${targetDir}/index.ts\` barrel.`,
              remediation: `Import cross-component symbols exclusively from the barrel \`src/${targetDir}/index.ts\`.`,
            });
          }

          const allowed = ALLOWED_EDGES[sourceDir];
          if (!allowed?.has(targetDir)) {
            violations.push({
              ruleId: 'A-01',
              file: relFile,
              line: imp.line,
              message: `Forbidden component dependency \`${COMPONENT_NAMES[sourceDir]} -> ${COMPONENT_NAMES[targetDir] ?? targetDir}\` via "${spec}".`,
              remediation: getEdgeViolationRemediation(sourceDir, targetDir),
            });
          }
        }
      }
    }
  }

  checkProcessEnvAccess(sourceFile, relFile, violations, policy);
  const checkProcess = executionGuard(sourceFile, violations);

  // Walk AST for A-03 routes/DDL and A-05 hardcoded DSN / unpinned PG16
  function walkGeneral(node: ts.Node): void {
    checkPublication(node, sourceFile, violations);
    checkDomainBoundaries(node, sourceFile, violations, policy);
    checkProcess(node);
    if (ts.isCallExpression(node)) {
      if ((node.expression.kind === ts.SyntaxKind.ImportKeyword || callName(node) === 'require') &&
          (!node.arguments[0] || !ts.isStringLiteral(node.arguments[0]))) violations.push({
        ruleId: 'A-01', file: relFile, line: getLineNumber(sourceFile, node),
        message: 'Unresolved dynamic module dependency.', remediation: 'Use literal imports from approved component barrels.',
      });
    }
    if (sourceDir === 'storage' && ts.isNewExpression(node) &&
        /^(?:pg\.)?(?:Pool|Client)$/.test(node.expression.getText(sourceFile))) {
      const config = node.arguments?.[0];
      const options = literalObject(config) ? config : undefined;
      const host = options && field(options, 'host');
      if (!options || !host || !(ts.isPropertyAccessExpression(host) || ts.isIdentifier(host)) ||
          ['ssl', 'password', 'connectionString'].some(key => findObjectProperty(options, key))) {
        rejectDatabase(violations, relFile, getLineNumber(sourceFile, node));
      }
    }
    if (sourceDir !== 'storage' && (
      (ts.isMethodSignature(node) && /^(?:query|execute)$/i.test(getPropertyNameText(node.name) ?? '')) ||
      (ts.isPropertyAssignment(node) && getPropertyNameText(node.name) === 'availableTools' &&
        relFile !== 'src/orchestrator/sdk-client.ts') ||
      (ts.isIdentifier(node) && /^(?:mcpServers?|querySql|executeSql|rawSql|runSql|executeQuery|queryRaw|executeRaw|query_readonly_views|search_sessions_lexical|search_memory_lexical)$/i.test(node.text)) ||
      (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'query') ||
      (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'defineTool' &&
        !(relFile === 'src/orchestrator/sdk-client.ts' && ts.isArrayLiteralExpression(node.parent) &&
          ts.isPropertyAssignment(node.parent.parent) && getPropertyNameText(node.parent.parent.name) === 'tools')) ||
      (ts.isStringLiteralLike(node) && /postgres[-_]?mcp|mcp[-_]?(?:server[-_]?)?postgres|genai-toolbox|^mcpServers$|^search_(sessions|memory)_lexical$/i.test(node.text))
    )) rejectTool(violations, relFile, getLineNumber(sourceFile, node));

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const val = node.text;

      // A-03: legacy API route strings
      const routeMatch = /\/api\/([a-z0-9_-]+)(?:\/|$|\?)/i.exec(val);
      if (routeMatch && LEGACY_ARCHON_DOMAINS.has(routeMatch[1]!.toLowerCase())) {
        violations.push({
          ruleId: 'A-03',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden legacy Archon API route "${val}".`,
          remediation:
            'Remove legacy non-session API routes; Archon-Lite is strictly sessions-only.',
        });
      }

      // A-03: legacy CREATE TABLE in inline SQL
      const ddlMatch =
        /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_-]+)"?/i.exec(
          val,
        );
      if (ddlMatch && LEGACY_ARCHON_DOMAINS.has(ddlMatch[1]!.toLowerCase())) {
        violations.push({
          ruleId: 'A-03',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden legacy Archon table "${ddlMatch[1]!}" in SQL literal.`,
          remediation:
            'Remove legacy non-session tables; Archon-Lite is strictly sessions-only.',
        });
      }

      if (/postgres(?:ql)?:\/\//i.test(val) && !isInsideForbiddenConstantOrError(node)) {
        rejectDatabase(violations, relFile, getLineNumber(sourceFile, node));
      }

      // A-05: unallowlisted or unpinned pgvector image reference in src/
      const trimmedVal = val.trim();
      const looksLikePgvectorImage =
        !/^https?:\/\//i.test(trimmedVal) &&
        (val.includes('pgvector/pgvector') ||
          val.includes('ghcr.io/dunalduck0/archon-lite/pgvector') ||
          PGVECTOR_IMAGE_REF_REGEX.test(val));
      if (
        looksLikePgvectorImage &&
        !isInsideForbiddenConstantOrError(node)
      ) {
        const repoMatch = /^([^:@]+)(?:[:@]|$)/.exec(trimmedVal);
        const repo = repoMatch?.[1] ?? trimmedVal;
        const isAllowedRepo = ALLOWED_PG_IMAGE_REPOS.has(repo);
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: isAllowedRepo
            ? 'PostgreSQL containers are not permitted in runtime code.'
            : `Unallowlisted or unpinned pgvector image reference "${val}" in source code.`,
          remediation:
            'Use native PostgreSQL; only docker-compose.test.yml may use an allowlisted PostgreSQL image pinned by immutable `@sha256:<64-hex>` digest (`ghcr.io/dunalduck0/archon-lite/pgvector:pg16@sha256:...`).',
        });
      }
    }

    ts.forEachChild(node, walkGeneral);
  }

  // Component-specific static guards
  if (relFile === 'src/storage/index.ts') {
    checkStorageBarrelExports(rootDir, sourceFile, relFile, violations);
  }
  walkGeneral(sourceFile);
  if (sourceDir === 'sandbox') {
    checkSandboxFile(sourceFile, relFile, violations);
  }
  if (relFile === 'src/orchestrator/sdk-client.ts') {
    checkSdkClientFile(sourceFile, relFile, violations);
  }
  if (sourceDir === 'web') {
    checkWebFile(sourceFile, relFile, violations);
  }
}

export function lintRepository(rootDir: string, additionalRetirements: readonly Transition[] = []): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const files = walkFiles(rootDir);
  const policy: RepositoryPolicy = {
    configRead: false, imports: [], retired: new Set([...activeRetirements, ...additionalRetirements]),
  };
  if (files.includes(designPath) || files.includes('scripts/arch-lint.ts')) {
    const design = path.join(rootDir, designPath);
    checkMirrors(files.includes(designPath) && fs.lstatSync(design).isFile() ? fs.readFileSync(design, 'utf8') : '', violations);
  }
  const config = 'deploy/postgres/postgresql.conf';
  if (files.includes(config) && fs.lstatSync(path.join(rootDir, config)).isFile()) {
    const text = fs.readFileSync(path.join(rootDir, config), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const setting = postgresSetting(line.split('#', 1)[0]!.trim());
      if (setting?.key === 'unix_socket_directories') policy.socketDirectory = setting.arg;
    }
  }

  checkPackageJson(rootDir, violations);
  if (files.includes('docker-compose.test.yml') || files.some(file => file.startsWith('deploy/postgres/'))) {
    for (const file of ['deploy/postgres/pg_hba.conf', 'deploy/postgres/pg_ident.conf']) {
      if (!files.includes(file)) rejectDatabase(violations, file, 1);
    }
  }

  for (const relFile of files) {
    const fullPath = path.join(rootDir, relFile);
    let isSymlink: boolean;
    try {
      isSymlink = fs.lstatSync(fullPath).isSymbolicLink();
    } catch {
      continue;
    }

    // A-02: forbid .sh scripts anywhere in repository (checked before symlink returns)
    if (relFile.endsWith('.sh')) {
      violations.push({
        ruleId: 'A-02',
        file: relFile,
        line: 1,
        message: `Forbidden shell script "${relFile}".`,
        remediation:
          'Remove `.sh` shell scripts; use Node.js 24 TypeScript or declarative systemd/compose/config files.',
      });
      continue;
    }

    // Fail closed on symlinks in guarded source, deploy, compose, db/migrations, docker, and manifest paths
    if (isSymlink) {
      const symBaseName = path.basename(relFile);
      const isComposeSymlink =
        /^docker-compose.*\.ya?ml$/i.test(symBaseName) ||
        /^compose.*\.ya?ml$/i.test(symBaseName);
      const isDockerfileSymlink =
        symBaseName === 'Dockerfile' ||
        symBaseName.startsWith('Dockerfile.') ||
        symBaseName.endsWith('.Dockerfile');
      const isDbMigrationSymlink =
        relFile === 'db' ||
        relFile === 'db/migrations' ||
        relFile.startsWith('db/migrations/');

      if (relFile === 'src' || relFile.startsWith('src/')) {
        violations.push({
          ruleId: 'A-01',
          file: relFile,
          line: 1,
          message: `Symlinked path "${relFile}" inside src/ is forbidden.`,
          remediation:
            'Replace symlinks under `src/` with regular directories and files so module-boundary and import checks cannot be bypassed.',
        });
      } else if (
        relFile === 'deploy' ||
        relFile === 'deploy/toolbox' ||
        relFile.startsWith('deploy/toolbox/')
      ) {
        violations.push({
          ruleId: 'A-09',
          file: relFile,
          line: 1,
          message: `Symlinked path "${relFile}" in deployment/toolbox tree is forbidden.`,
          remediation:
            'Replace symlinked `deploy/` or `deploy/toolbox/` directories/files with regular symlink-free directories and files.',
        });
      } else if (relFile.startsWith('deploy/') || isComposeSymlink || isDbMigrationSymlink) {
        violations.push({
          ruleId: relFile.includes('systemd') ? 'A-12' : 'A-05',
          file: relFile,
          line: 1,
          message: `Symlinked guarded deployment, Compose, or DB migration path "${relFile}" is forbidden.`,
          remediation:
            'Replace symlinked deployment, Compose, or `db/migrations/` directories/files with regular files so static security checks inspect the effective artifact.',
        });
      } else if (isDockerfileSymlink || relFile === 'docker' || relFile.startsWith('docker/')) {
        violations.push({
          ruleId: isDockerfileSymlink ? 'A-05' : 'A-06',
          file: relFile,
          line: 1,
          message: `Symlinked Dockerfile or container asset path "${relFile}" is forbidden.`,
          remediation:
            'Replace symlinked Dockerfiles or `docker/` directories with regular files so static credential and sandbox checks inspect the effective artifact.',
        });
      } else if (
        relFile === 'package.json' ||
        relFile.endsWith('.yml') ||
        relFile.endsWith('.yaml')
      ) {
        violations.push({
          ruleId: 'A-02',
          file: relFile,
          line: 1,
          message: `Symlinked manifest/config path "${relFile}" is forbidden.`,
          remediation:
            'Replace symlinked package or YAML manifests with regular files so A-02 checks cannot be bypassed.',
        });
      }
      continue;
    }

    if (relFile.startsWith('deploy/') && !/\.md$/i.test(relFile)) {
      const text = fs.readFileSync(fullPath, 'utf8');
      const mcp = /mcpServers|postgres[-_]?mcp|mcp[-_]?(?:server[-_]?)?postgres|genai-toolbox/i.exec(text);
      if (mcp || /\/(?:toolbox|mcp)[/.]/i.test(relFile)) {
        rejectTool(violations, relFile, mcp ? findLineInText(text, mcp[0]) : 1);
      }
      checkPeerPolicy(relFile, text, violations, policy);
      checkDeployment(relFile, text, violations);
    }

    // Compose and Kubernetes manifest checks
    if (relFile.endsWith('.yml') || relFile.endsWith('.yaml')) {
      const baseName = path.basename(relFile);
      if (
        /^docker-compose.*\.ya?ml$/i.test(baseName) ||
        /^compose.*\.ya?ml$/i.test(baseName)
      ) {
        checkComposeFile(rootDir, relFile, violations);
      }
      checkKubernetesManifest(rootDir, relFile, violations);
      continue;
    }

    // Dockerfile password checks
    const baseName = path.basename(relFile);
    if (
      baseName === 'Dockerfile' ||
      baseName.startsWith('Dockerfile.') ||
      baseName.endsWith('.Dockerfile')
    ) {
      checkDockerfile(rootDir, relFile, violations);
      continue;
    }

    // SQL migration checks (A-03)
    if (relFile.startsWith('db/migrations/') && relFile.endsWith('.sql')) {
      checkSqlFile(rootDir, relFile, violations);
      continue;
    }

    // Systemd unit profile checks (A-12)
    if (relFile.startsWith('deploy/systemd/') && /\.(?:service|timer|socket|path)$/.test(relFile)) {
      checkSystemdUnit(rootDir, relFile, violations);
      continue;
    }

    if (relFile.startsWith('docker/workspace/') && /\.[cm]?[jt]s$/.test(relFile)) {
      const source = ts.createSourceFile(relFile, fs.readFileSync(fullPath, 'utf8'), ts.ScriptTarget.Latest, true);
      const checkProcess = executionGuard(source, violations);
      function visit(node: ts.Node): void {
        checkProcess(node);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }

    // Production TypeScript and JavaScript.
    if (
      relFile.startsWith('src/') &&
      /\.(?:[mc]?[jt]s|[jt]sx)$/.test(relFile)
    ) {
      checkSrcTypeScriptFile(rootDir, relFile, violations, policy);
    }
  }

  checkCycles(policy.imports, violations);
  return violations;
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  const rootFlagIndex = process.argv.indexOf('--root');
  const rootDir =
    rootFlagIndex !== -1 && process.argv[rootFlagIndex + 1]
      ? path.resolve(process.argv[rootFlagIndex + 1]!)
      : process.cwd();

  const violations = lintRepository(rootDir);
  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(formatViolation(violation));
    }
    console.error(
      `\narch-lint failed with ${violations.length} violation(s).`,
    );
    process.exit(1);
  }
  console.log('arch-lint: OK (0 violations).');
}
