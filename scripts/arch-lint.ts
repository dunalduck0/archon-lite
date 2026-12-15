import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import YAML, { LineCounter } from 'yaml';

export type ArchRuleId =
  | 'A-01'
  | 'A-02'
  | 'A-03'
  | 'A-05'
  | 'A-06'
  | 'A-07'
  | 'A-09'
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

const COMPONENT_NAMES: Record<string, string> = {
  shared: 'shared-kernel',
  storage: 'storage-core',
  auth: 'auth-principal',
  sandbox: 'sandbox-broker',
  search: 'search-memory',
  orchestrator: 'agent-orchestrator',
  'pr-clock': 'pr-clock',
  mcp: 'mcp-servers',
  web: 'http-web-api',
  app: 'daemon-app',
};

const COMPONENT_LAYERS: Record<string, number> = {
  shared: 0,
  storage: 1,
  auth: 2,
  sandbox: 3,
  search: 3,
  orchestrator: 3,
  'pr-clock': 3,
  mcp: 4,
  web: 4,
  app: 4,
};

// Explicit 5-layer downward-or-same-layer-acyclic 28-edge matrix from docs/design-docs/design.md
const ALLOWED_EDGES: Record<string, ReadonlySet<string>> = {
  app: new Set([
    'web',
    'mcp',
    'pr-clock',
    'orchestrator',
    'search',
    'sandbox',
    'auth',
    'storage',
    'shared',
  ]),
  web: new Set(['pr-clock', 'orchestrator', 'search', 'shared']),
  mcp: new Set(['shared']),
  'pr-clock': new Set(['orchestrator', 'auth', 'shared']),
  orchestrator: new Set(['search', 'sandbox', 'auth', 'shared']),
  search: new Set(['auth', 'shared']),
  sandbox: new Set(['auth', 'shared']),
  auth: new Set(['storage', 'shared']),
  storage: new Set(['shared']),
  shared: new Set([]),
};

const L3_STORE_PORTS: Record<string, string> = {
  sandbox: 'BrokerStorePort',
  search: 'SearchMemoryStorePort',
  orchestrator: 'SessionStorePort',
  'pr-clock': 'PrClockStorePort',
};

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

const ALLOWED_MCP_TOOLS = new Set([
  'search_sessions',
  'get_session_events',
  'search_all',
  'search_memories',
  'get_memory',
  'propose_memory',
  'edit_memory',
]);

const PG16_DIGEST_REGEX = /^pgvector\/pgvector:pg16@sha256:[a-f0-9]{64}$/;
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

  function visit(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        results.push(toPosix(path.relative(rootDir, fullPath)));
      }
    }
  }

  visit(rootDir);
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

function checkComposeFile(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const raw = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const lineCounter = new LineCounter();
  const doc = YAML.parseDocument(raw, { lineCounter });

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

  const servicesNode = doc.get('services', true);
  if (!YAML.isMap(servicesNode)) {
    return;
  }

  for (const servicePair of servicesNode.items) {
    const serviceName = String(servicePair.key);
    const serviceVal = servicePair.value;
    if (!YAML.isMap(serviceVal)) {
      continue;
    }

    // Check image digest pin for pgvector/pgvector
    const imageNode = serviceVal.get('image', true);
    if (YAML.isScalar(imageNode) && typeof imageNode.value === 'string') {
      const imageVal = imageNode.value.trim();
      if (
        imageVal.includes('pgvector/pgvector') &&
        !PG16_DIGEST_REGEX.test(imageVal)
      ) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getNodeLine(imageNode),
          message: `Service "${serviceName}" uses unpinned image "${imageVal}" instead of an immutable @sha256: digest.`,
          remediation:
            'Pin PostgreSQL to an immutable image digest: `pgvector/pgvector:pg16@sha256:<64-hex-digest>`.',
        });
      }
    }

    // Check ports prefix 127.0.0.1:
    const portsNode = serviceVal.get('ports', true);
    if (YAML.isSeq(portsNode)) {
      for (const portItem of portsNode.items) {
        if (YAML.isScalar(portItem)) {
          const portStr = String(portItem.value).trim();
          if (!portStr.startsWith('127.0.0.1:')) {
            violations.push({
              ruleId: 'A-05',
              file: relFile,
              line: getNodeLine(portItem),
              message: `Compose service "${serviceName}" publishes non-loopback port "${portStr}".`,
              remediation:
                'Prefix every compose `ports:` entry with `127.0.0.1:` (for example `127.0.0.1:5432:5432` or `127.0.0.1:0:5432`).',
            });
          }
        } else if (YAML.isMap(portItem)) {
          const hostIp = portItem.get('host_ip');
          if (hostIp !== '127.0.0.1') {
            violations.push({
              ruleId: 'A-05',
              file: relFile,
              line: getNodeLine(portItem),
              message: `Compose service "${serviceName}" publishes port mapping without host_ip: "127.0.0.1".`,
              remediation:
                'Set `host_ip: "127.0.0.1"` or use the short `127.0.0.1:<host>:<container>` form.',
            });
          }
        }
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
              'Never commit plaintext DB passwords; inject credentials at runtime via `SecretKeyProvider` (`LoadCredential`) or required `${ENV_VAR:?...}` interpolation.',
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
              'Never commit plaintext DB passwords; inject credentials at runtime via `SecretKeyProvider` (`LoadCredential`) or required `${ENV_VAR:?...}` interpolation.',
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
    const match =
      /^(?:ENV|ARG)\s+(POSTGRES_PASSWORD|PGPASSWORD|DATABASE_URL|ARCHON_[A-Z0-9_]*_PASSWORD|DB_PASSWORD)(?:=|\s+)(.+)$/i.exec(
        trimmed,
      );
    if (match) {
      const key = match[1]!;
      const value = match[2]!.trim().replace(/^["']|["']$/g, '');
      if (value.length > 0 && !PURE_ENV_VAR_REGEX.test(value)) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: i + 1,
          message: `Plaintext DB password committed in Dockerfile via "${key}".`,
          remediation:
            'Never hardcode database passwords in Dockerfiles; supply credentials at runtime via `SecretKeyProvider` (`LoadCredential`).',
        });
      }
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

function parseSystemdUnit(content: string): SystemdDirective[] {
  const directives: SystemdDirective[] = [];
  const lines = content.split(/\r?\n/);
  let section = '';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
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
        line: i + 1,
      });
    }
  }

  return directives;
}

function checkSystemdUnit(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const raw = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
  const directives = parseSystemdUnit(raw);
  const baseName = path.basename(relFile);
  const isRuntimeService = baseName === 'archon-lite.service';
  const isRootless = relFile.includes('/rootless/');
  const isRootful = relFile.includes('/rootful/');

  // 1. Both profiles: forbid MemoryDenyWriteExecute=yes
  for (const d of directives) {
    if (
      d.key === 'MemoryDenyWriteExecute' &&
      /^(yes|true|1|on)$/i.test(d.value)
    ) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: d.line,
        message: 'Forbidden directive `MemoryDenyWriteExecute=yes` breaks Node.js V8 JIT.',
        remediation:
          'Remove `MemoryDenyWriteExecute=yes` from systemd units running Node.js 24 (V8 JIT requires executable heap mappings).',
      });
    }

    // 2. Both profiles: forbid archon_admin in runtime archon-lite.service
    if (isRuntimeService && /\barchon_admin\b/.test(d.value)) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: d.line,
        message: `Runtime service "${baseName}" must not load or reference maintenance-only credential "archon_admin" (${d.key}=${d.value}).`,
        remediation:
          'Remove `archon_admin` from runtime `archon-lite.service`; load `archon_admin` ONLY in offline maintenance CLI invocations and `archon-lite-backup.service`.',
      });
    }
  }

  // 3. Common runtime hardening directives on archon-lite.service
  if (isRuntimeService) {
    const requiredRuntimeDirectives: Array<[string, string]> = [
      ['UMask', '0077'],
      ['ProtectSystem', 'strict'],
      ['NoNewPrivileges', 'yes'],
      ['KillMode', 'control-group'],
      ['Restart', 'on-failure'],
    ];
    for (const [key, expected] of requiredRuntimeDirectives) {
      const found = directives.find((d) => d.key === key && d.value === expected);
      if (!found) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: 1,
          message: `Runtime systemd unit "${baseName}" is missing required hardening directive \`${key}=${expected}\`.`,
          remediation: `Add \`${key}=${expected}\` under [Service] in ${relFile}.`,
        });
      }
    }
  }

  // 4. Rootless profile checks
  if (isRootless) {
    for (const d of directives) {
      if (
        (d.key === 'After' ||
          d.key === 'Requires' ||
          d.key === 'BindsTo' ||
          d.key === 'Wants') &&
        /(?:^|\s)docker\.service(?:\s|$)/.test(d.value)
      ) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: d.line,
          message: `Rootless systemd unit must not depend on system \`${d.key}=${d.value}\` (docker.service).`,
          remediation:
            'Remove system `After=/Requires=docker.service` from rootless units; use user `docker.service` with `loginctl enable-linger` and an explicit `DOCKER_HOST` startup probe.',
        });
      }

      if (d.key === 'ReadWritePaths' && /\/run\/user(?:\/|\b)/.test(d.value)) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: d.line,
          message: `Rootless systemd unit sets overly broad \`ReadWritePaths\` covering \`/run/user/...\` (${d.value}).`,
          remediation:
            'Restrict `ReadWritePaths` narrowly to Archon-Lite state, SDK homes, and backup staging; never grant write access over Docker’s entire `/run/user/<uid>` directory.',
        });
      }
    }

    const hasReadWritePaths = directives.some(
      (d) => d.key === 'ReadWritePaths' && d.value.length > 0,
    );
    if (!hasReadWritePaths) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: 1,
        message: 'Rootless systemd unit is missing narrow `ReadWritePaths=`.',
        remediation:
          'Declare narrow `ReadWritePaths=` for app state, SDK homes, and backup staging (never `/run/user/...`).',
      });
    }

    const hasDockerHostEnv = directives.some(
      (d) => d.key === 'Environment' && d.value.includes('DOCKER_HOST='),
    );
    const hasStartupProbe = directives.some(
      (d) =>
        d.key === 'ExecStartPre' ||
        (d.key === 'ExecStart' && /docker|probe/i.test(d.value)),
    );
    if (!hasDockerHostEnv || !hasStartupProbe) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: 1,
        message:
          'Rootless systemd unit must declare `Environment=DOCKER_HOST=...` and an explicit startup reachability probe (`ExecStartPre=`).',
        remediation:
          'Set `Environment=DOCKER_HOST=unix:///run/user/%U/docker.sock` and probe Docker socket reachability on startup.',
      });
    }
  }

  // 5. Rootful profile checks
  if (isRootful) {
    const hasUser = directives.some(
      (d) => d.key === 'User' && d.value === 'archon-lite',
    );
    if (!hasUser) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: 1,
        message: 'Rootful systemd unit is missing `User=archon-lite`.',
        remediation:
          'Declare `User=archon-lite` under [Service] so the daemon never runs as host root.',
      });
    }

    if (isRuntimeService) {
      const hasAfterDocker = directives.some(
        (d) =>
          d.key === 'After' && /(?:^|\s)docker\.service(?:\s|$)/.test(d.value),
      );
      const hasRequiresDocker = directives.some(
        (d) =>
          d.key === 'Requires' &&
          /(?:^|\s)docker\.service(?:\s|$)/.test(d.value),
      );
      if (!hasAfterDocker || !hasRequiresDocker) {
        violations.push({
          ruleId: 'A-12',
          file: relFile,
          line: 1,
          message:
            'Rootful runtime unit must declare system `After=` and `Requires=` for `docker.service`.',
          remediation:
            'Add `After=network-online.target docker.service` and `Requires=docker.service` under [Unit] in the rootful profile.',
        });
      }

      const requiredRootfulRuntime: Array<[string, string]> = [
        ['RuntimeDirectory', 'archon-lite'],
        ['RuntimeDirectoryMode', '0700'],
        ['StateDirectory', 'archon-lite'],
      ];
      for (const [key, expected] of requiredRootfulRuntime) {
        const found = directives.find(
          (d) => d.key === key && d.value === expected,
        );
        if (!found) {
          violations.push({
            ruleId: 'A-12',
            file: relFile,
            line: 1,
            message: `Rootful runtime unit is missing \`${key}=${expected}\`.`,
            remediation: `Add \`${key}=${expected}\` under [Service] in ${relFile}.`,
          });
        }
      }
    }

    const hasReadWritePaths = directives.some(
      (d) => d.key === 'ReadWritePaths' && d.value.length > 0,
    );
    if (!hasReadWritePaths) {
      violations.push({
        ruleId: 'A-12',
        file: relFile,
        line: 1,
        message: 'Rootful systemd unit is missing narrow `ReadWritePaths=`.',
        remediation:
          'Declare narrow `ReadWritePaths=` for app state and SDK homes under `ProtectSystem=strict`.',
      });
    }
  }
}

function getEdgeViolationRemediation(sourceDir: string, targetDir: string): string {
  if (sourceDir === 'web' && targetDir === 'auth') {
    return 'Remove skip-layer import `http-web-api -> auth-principal`; inject `AuthWebPort` from `src/shared/index.ts` via `daemon-app` per the 28-edge matrix.';
  }
  if (sourceDir === 'web' && targetDir === 'storage') {
    return 'Remove skip-layer import `http-web-api -> storage-core`; access domain operations via L3 services and `shared-kernel` ports per the 28-edge matrix.';
  }
  if (targetDir === 'storage' && sourceDir in L3_STORE_PORTS) {
    const portName = L3_STORE_PORTS[sourceDir]!;
    return `Remove L3->L1 skip-layer import; inject \`${portName}\` from \`src/shared/index.ts\` via \`daemon-app\` per the 28-edge matrix.`;
  }
  if (sourceDir === 'mcp') {
    return 'mcp-servers may import ONLY `shared-kernel` (`src/shared/index.ts`); call daemon services over the `$RUNTIME_DIRECTORY` Unix domain socket IPC.';
  }
  const sourceLayer = COMPONENT_LAYERS[sourceDir];
  const targetLayer = COMPONENT_LAYERS[targetDir];
  if (sourceLayer !== undefined && targetLayer !== undefined) {
    if (sourceLayer === targetLayer) {
      return `Remove reversed same-layer import \`${COMPONENT_NAMES[sourceDir]} -> ${COMPONENT_NAMES[targetDir]}\`; dependencies must follow the 5-layer downward-or-same-layer-acyclic 28-edge matrix.`;
    }
    if (sourceLayer < targetLayer) {
      return `Remove upward/circular import \`${COMPONENT_NAMES[sourceDir]} -> ${COMPONENT_NAMES[targetDir]}\`; dependencies must remain acyclic and follow the 5-layer 28-edge matrix.`;
    }
  }
  return `Remove disallowed import from \`${sourceDir}\` to \`${targetDir}\`; follow the 5-layer downward-or-same-layer-acyclic 28-edge dependency matrix.`;
}

function checkStorageBarrelExports(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  const PG_POOL_TYPE_NAMES = new Set(['Pool', 'PoolClient', 'Client']);

  function referencesPgPoolType(typeNode: ts.TypeNode | undefined): boolean {
    if (!typeNode) {
      return false;
    }
    let found = false;
    function scan(node: ts.Node): void {
      if (ts.isTypeReferenceNode(node)) {
        const name = node.typeName.getText(sourceFile);
        const lastSegment = name.split('.').pop() ?? name;
        if (PG_POOL_TYPE_NAMES.has(lastSegment)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(node, scan);
    }
    scan(typeNode);
    return found;
  }

  for (const stmt of sourceFile.statements) {
    if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      isPgPackage(stmt.moduleSpecifier.text)
    ) {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: getLineNumber(sourceFile, stmt),
        message: 'src/storage/index.ts must not re-export raw `pg` symbols.',
        remediation:
          'Keep raw `pg` pools private inside `storage-core` and export only typed domain repositories.',
      });
    }

    const isExported =
      ts.canHaveModifiers(stmt) &&
      ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) {
      continue;
    }

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const fnName = stmt.name.text;
      if (
        /^(get|create|export|raw).*Pool$/i.test(fnName) ||
        referencesPgPoolType(stmt.type)
      ) {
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
          /^(get|create|export|raw).*Pool$/i.test(varName) ||
          varName === 'Pool' ||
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
    }
  }
}

function checkSandboxFile(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  function visit(node: ts.Node): void {
    // 1. Docker socket bind-mount & forbidden container flags in string literals
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const val = node.text;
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

      if (
        FORBIDDEN_CONTAINER_FLAGS.has(val) &&
        !isInsideForbiddenConstantOrError(node)
      ) {
        violations.push({
          ruleId: 'A-06',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Forbidden insecure container flag "${val}" in sandbox-broker.`,
          remediation:
            'Use hardened non-root container flags (`--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--network=none`, zero `PortBindings`).',
        });
      }
    }

    // 2. Host config object properties enabling insecure modes or PortBindings
    if (ts.isPropertyAssignment(node)) {
      const propName = getPropertyNameText(node.name);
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
        (propName === 'PidMode' ||
          propName === 'NetworkMode' ||
          propName === 'UsernsMode') &&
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

    // 3. Host `git` invoked on container-writable workspace paths
    if (ts.isCallExpression(node)) {
      const calleeText = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : '';
      const isProcessSpawn =
        calleeText === 'execFile' ||
        calleeText === 'execFileSync' ||
        calleeText === 'spawn' ||
        calleeText === 'spawnSync' ||
        calleeText === 'exec' ||
        calleeText === 'execSync';

      if (isProcessSpawn && node.arguments.length >= 1) {
        const firstArg = node.arguments[0]!;
        const isHostGit =
          ts.isStringLiteral(firstArg) &&
          (firstArg.text === 'git' || /^git\s+/.test(firstArg.text));
        if (isHostGit) {
          const callText = node.getText(sourceFile);
          if (/\/workspace\b|workspaceVolume|workspacePath|containerWorkspace/i.test(callText)) {
            violations.push({
              ruleId: 'A-06',
              file: relFile,
              line: getLineNumber(sourceFile, node),
              message:
                'Host `git` invoked directly on container-writable workspace path.',
              remediation:
                'Never run host `git` on container-writable workspace paths; run `git` inside the workspace container or use the read-only `--network=none` `exportBundle` helper against the broker-owned bare mirror.',
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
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
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line,
        message: `SDK \`${methodName}()\` call is missing explicit options object with \`tools.availableTools\` and \`systemMessage: { mode: "replace", content }\`.`,
        remediation:
          'Pass `{ tools: { availableTools: [...] }, systemMessage: { mode: "replace", content } }` on every SDK session create and permitted resume call.',
      });
      return;
    }

    // Check tools.availableTools
    const toolsProp = findObjectProperty(optionsNode, 'tools');
    let hasAvailableTools = false;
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

    // Check systemMessage: { mode: "replace", content }
    const sysMsgProp = findObjectProperty(optionsNode, 'systemMessage');
    if (!sysMsgProp) {
      violations.push({
        ruleId: 'A-07',
        file: relFile,
        line,
        message: `SDK \`${methodName}()\` call omits \`systemMessage\`.`,
        remediation:
          'Pass `systemMessage: { mode: "replace", content }` backed by versioned prompts in `src/orchestrator/prompts.ts` on every SDK create and permitted resume call.',
      });
      return;
    }

    if (
      ts.isPropertyAssignment(sysMsgProp) &&
      ts.isObjectLiteralExpression(sysMsgProp.initializer)
    ) {
      const modeProp = findObjectProperty(sysMsgProp.initializer, 'mode');
      const contentProp = findObjectProperty(sysMsgProp.initializer, 'content');

      let modeValue: string | null = null;
      if (
        modeProp &&
        ts.isPropertyAssignment(modeProp) &&
        ts.isStringLiteral(modeProp.initializer)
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
      let hasModeEmpty = false;
      if (firstArg && ts.isObjectLiteralExpression(firstArg)) {
        const modeProp = findObjectProperty(firstArg, 'mode');
        if (
          modeProp &&
          ts.isPropertyAssignment(modeProp) &&
          ts.isStringLiteral(modeProp.initializer) &&
          modeProp.initializer.text === 'empty'
        ) {
          hasModeEmpty = true;
        }
      }
      if (!hasModeEmpty) {
        violations.push({
          ruleId: 'A-07',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: '`new CopilotClient(...)` must explicitly configure client-level `mode: "empty"`.',
          remediation:
            'Construct `new CopilotClient({ mode: "empty", ... })` per isolated `COPILOT_HOME/<github_user_id>` with explicit spawned stdio transport.',
        });
      }
    }

    // Check createSession(...) and resumeSession(...) / resume(...)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const methodName = node.expression.name.text;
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

function checkMcpFile(
  sourceFile: ts.SourceFile,
  relFile: string,
  violations: ArchViolation[],
): void {
  const RAW_SQL_TOOL_REGEX = /(?:^|[_-])(sql|raw_query|exec_query|execute_query|run_query)(?:$|[_-])/i;

  function validateToolName(toolName: string, node: ts.Node): void {
    if (RAW_SQL_TOOL_REGEX.test(toolName) || !ALLOWED_MCP_TOOLS.has(toolName)) {
      violations.push({
        ruleId: 'A-09',
        file: relFile,
        line: getLineNumber(sourceFile, node),
        message: `Disallowed MCP tool "${toolName}" registered in mcp-servers.`,
        remediation:
          'Expose only structured allowlisted MCP tools (`search_sessions`, `get_session_events`, `search_all`, `search_memories`, `get_memory`, `propose_memory`, `edit_memory`) backed by daemon Unix socket IPC; never expose raw SQL execution.',
      });
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const calleeName = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : '';
      if (
        calleeName === 'registerTool' ||
        calleeName === 'addTool' ||
        calleeName === 'defineTool' ||
        calleeName === 'tool'
      ) {
        const firstArg = node.arguments[0];
        if (firstArg && ts.isStringLiteral(firstArg)) {
          validateToolName(firstArg.text, firstArg);
        } else if (firstArg && ts.isObjectLiteralExpression(firstArg)) {
          const nameProp = findObjectProperty(firstArg, 'name');
          if (
            nameProp &&
            ts.isPropertyAssignment(nameProp) &&
            ts.isStringLiteral(nameProp.initializer)
          ) {
            validateToolName(nameProp.initializer.text, nameProp);
          }
        }
      }
    }

    if (ts.isPropertyAssignment(node) && getPropertyNameText(node.name) === 'name') {
      if (
        ts.isStringLiteral(node.initializer) &&
        RAW_SQL_TOOL_REGEX.test(node.initializer.text)
      ) {
        validateToolName(node.initializer.text, node);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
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

function checkSrcTypeScriptFile(
  rootDir: string,
  relFile: string,
  violations: ArchViolation[],
): void {
  const parts = relFile.split('/');
  const sourceDir = parts[1];
  if (!sourceDir) {
    return;
  }

  // Check top-level component directory validity (A-01 / A-03)
  if (!(sourceDir in COMPONENT_NAMES)) {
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
        message: `Unknown component directory "src/${sourceDir}/" outside the 10-component architecture.`,
        remediation:
          'Place code only inside the 10 designated component directories defined in `docs/design-docs/design.md`.',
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

    // A-05 (+ A-09 for mcp): pg package isolation
    if (isPgPackage(spec) && sourceDir !== 'storage') {
      violations.push({
        ruleId: 'A-05',
        file: relFile,
        line: imp.line,
        message: `Forbidden direct \`pg\` import "${spec}" outside \`src/storage/\`.`,
        remediation:
          'Keep all `pg` imports and pools strictly private inside `storage-core` (`src/storage/`) behind typed domain repository ports.',
      });
      if (sourceDir === 'mcp') {
        violations.push({
          ruleId: 'A-09',
          file: relFile,
          line: imp.line,
          message: `mcp-servers must not import \`${spec}\` directly.`,
          remediation:
            'Import only `src/shared/index.ts` in `src/mcp/` and communicate with the daemon via structured Unix domain socket IPC.',
        });
      }
      continue;
    }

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
      if (resolved.startsWith('src/')) {
        const targetParts = resolved.split('/');
        const targetDir = targetParts[1];
        if (targetDir && targetDir !== sourceDir) {
          const remainder = targetParts.slice(2).join('/');
          const isBarrel =
            remainder === '' ||
            remainder === 'index' ||
            remainder === 'index.ts' ||
            remainder === 'index.tsx' ||
            remainder === 'index.js' ||
            remainder === 'index.mjs' ||
            remainder === 'index.mts';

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
          if (targetDir in COMPONENT_NAMES && allowed && !allowed.has(targetDir)) {
            violations.push({
              ruleId: 'A-01',
              file: relFile,
              line: imp.line,
              message: `Forbidden component dependency \`${COMPONENT_NAMES[sourceDir]} -> ${COMPONENT_NAMES[targetDir]}\` via "${spec}".`,
              remediation: getEdgeViolationRemediation(sourceDir, targetDir),
            });

            if (
              sourceDir === 'mcp' &&
              (targetDir === 'search' || targetDir === 'storage')
            ) {
              violations.push({
                ruleId: 'A-09',
                file: relFile,
                line: imp.line,
                message: `mcp-servers must not import \`${COMPONENT_NAMES[targetDir]}\` directly.`,
                remediation:
                  'Import only `shared-kernel` (`src/shared/index.ts`) in `src/mcp/` and use structured Unix domain socket IPC.',
              });
            }
          }
        }
      }
    }
  }

  // Walk AST for A-01 process.env, A-03 routes/DDL, and A-05 hardcoded DSN / unpinned PG16
  function walkGeneral(node: ts.Node): void {
    // A-01: process.env reads outside src/app/
    if (sourceDir !== 'app') {
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === 'env' &&
        ((ts.isIdentifier(node.expression) && node.expression.text === 'process') ||
          (ts.isPropertyAccessExpression(node.expression) &&
            ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === 'globalThis' &&
            node.expression.name.text === 'process'))
      ) {
        violations.push({
          ruleId: 'A-01',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: 'Direct `process.env` read outside `daemon-app` (`src/app/`).',
          remediation:
            'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
        });
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer &&
        ts.isIdentifier(node.initializer) &&
        node.initializer.text === 'process' &&
        node.name.elements.some(
          (el) =>
            (el.propertyName &&
              ts.isIdentifier(el.propertyName) &&
              el.propertyName.text === 'env') ||
            (!el.propertyName && ts.isIdentifier(el.name) && el.name.text === 'env'),
        )
      ) {
        violations.push({
          ruleId: 'A-01',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: 'Direct `process.env` destructuring outside `daemon-app` (`src/app/`).',
          remediation:
            'Read `process.env` only in `src/app/` via `loadConfig(process.env)` and inject typed config slices.',
        });
      }
    }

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

      // A-05: hardcoded Postgres DSN password
      if (/postgres(?:ql)?:\/\/[^:@\s/$]+:[^@\s/$]+@/i.test(val)) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: 'Hardcoded PostgreSQL password inside connection URI string.',
          remediation:
            'Load database credentials exclusively via `SecretKeyProvider` (`LoadCredential` / `0600` keyfile).',
        });
      }

      // A-05: unpinned pgvector/pgvector image reference in src/
      if (
        val.includes('pgvector/pgvector') &&
        !PG16_DIGEST_REGEX.test(val.trim()) &&
        !isInsideForbiddenConstantOrError(node)
      ) {
        violations.push({
          ruleId: 'A-05',
          file: relFile,
          line: getLineNumber(sourceFile, node),
          message: `Unpinned pgvector image reference "${val}" in source code.`,
          remediation:
            'Pin PostgreSQL to an immutable `@sha256:<64-hex>` digest (`pgvector/pgvector:pg16@sha256:...`).',
        });
      }
    }

    ts.forEachChild(node, walkGeneral);
  }

  walkGeneral(sourceFile);

  // Component-specific static guards
  if (relFile === 'src/storage/index.ts') {
    checkStorageBarrelExports(sourceFile, relFile, violations);
  }
  if (sourceDir === 'sandbox') {
    checkSandboxFile(sourceFile, relFile, violations);
  }
  if (relFile === 'src/orchestrator/sdk-client.ts') {
    checkSdkClientFile(sourceFile, relFile, violations);
  }
  if (sourceDir === 'mcp') {
    checkMcpFile(sourceFile, relFile, violations);
  }
  if (sourceDir === 'web') {
    checkWebFile(sourceFile, relFile, violations);
  }
}

export function lintRepository(rootDir: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const files = walkFiles(rootDir);

  checkPackageJson(rootDir, violations);

  for (const relFile of files) {
    // A-02: forbid .sh scripts anywhere in repository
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

    // Compose files & Kubernetes manifest checks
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
    if (relFile.startsWith('deploy/systemd/') && relFile.endsWith('.service')) {
      checkSystemdUnit(rootDir, relFile, violations);
      continue;
    }

    // Source tree checks (A-01, A-02, A-03, A-05, A-06, A-07, A-09, A-12)
    if (
      relFile.startsWith('src/') &&
      /\.(?:ts|tsx|mts|js|mjs|cjs)$/.test(relFile)
    ) {
      checkSrcTypeScriptFile(rootDir, relFile, violations);
    }
  }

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
