import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface IndependenceViolation {
  readonly rule: 'INV-2';
  readonly file: string;
  readonly message: string;
}

const FORBIDDEN_PACKAGE_PREFIXES = [
  '@azure/',
  'azure-',
  '@health-futures/archon',
];

const FORBIDDEN_EXACT_PACKAGES = new Set([
  'msal',
  'applicationinsights',
  'archon',
]);

const FORBIDDEN_IMPORT_PATTERNS: readonly RegExp[] = [
  /['"`]@azure\/[^'"`]+['"`]/,
  /['"`]azure-[^'"`]+['"`]/,
  /['"`](?:msal|applicationinsights)['"`]/,
  /['"`](?:@health-futures\/archon|health-futures\/archon|archon\/server)(?:\/[^'"`]*)?['"`]/,
];

const ALLOWED_PUBLIC_REGISTRY_PREFIX = 'https://registry.npmjs.org/';
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage']);

function isForbiddenPackageName(name: string): boolean {
  const lower = name.toLowerCase();
  if (FORBIDDEN_EXACT_PACKAGES.has(lower)) {
    return true;
  }
  return FORBIDDEN_PACKAGE_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function checkPackageJson(rootDir: string, violations: IndependenceViolation[]): void {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return;
  }
  const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
  const depSections = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ] as const;

  for (const section of depSections) {
    const deps = parsed[section];
    if (!deps || typeof deps !== 'object') {
      continue;
    }
    for (const [depName, depVersion] of Object.entries(deps as Record<string, unknown>)) {
      if (isForbiddenPackageName(depName)) {
        violations.push({
          rule: 'INV-2',
          file: 'package.json',
          message: `Forbidden dependency "${depName}" in ${section}.`,
        });
      }
      if (typeof depVersion === 'string' && /health-futures\/archon|pkgs\.dev\.azure\.com/i.test(depVersion)) {
        violations.push({
          rule: 'INV-2',
          file: 'package.json',
          message: `Forbidden dependency source "${depVersion}" for "${depName}" in ${section}.`,
        });
      }
    }
  }
}

function checkPackageLock(rootDir: string, violations: IndependenceViolation[]): void {
  const lockPath = path.join(rootDir, 'package-lock.json');
  if (!fs.existsSync(lockPath)) {
    return;
  }
  const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
    packages?: Record<string, { resolved?: unknown }>;
  };
  const packages = parsed.packages;
  if (!packages || typeof packages !== 'object') {
    return;
  }

  for (const [pkgKey, meta] of Object.entries(packages)) {
    if (pkgKey === '') {
      continue;
    }
    const lastNodeModules = pkgKey.lastIndexOf('node_modules/');
    const pkgName = lastNodeModules === -1 ? pkgKey : pkgKey.slice(lastNodeModules + 'node_modules/'.length);
    if (isForbiddenPackageName(pkgName)) {
      violations.push({
        rule: 'INV-2',
        file: 'package-lock.json',
        message: `Forbidden locked package "${pkgName}".`,
      });
    }
    if (typeof meta?.resolved === 'string' && meta.resolved.length > 0) {
      if (!meta.resolved.startsWith(ALLOWED_PUBLIC_REGISTRY_PREFIX)) {
        violations.push({
          rule: 'INV-2',
          file: 'package-lock.json',
          message: `Non-public package source "${meta.resolved}" for "${pkgName}". Only ${ALLOWED_PUBLIC_REGISTRY_PREFIX} is permitted.`,
        });
      }
    }
  }
}

function checkNpmrc(rootDir: string, violations: IndependenceViolation[]): void {
  const npmrcPath = path.join(rootDir, '.npmrc');
  if (!fs.existsSync(npmrcPath)) {
    return;
  }
  const content = fs.readFileSync(npmrcPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue;
    }
    if (/registry\s*=/i.test(trimmed) && !trimmed.includes(ALLOWED_PUBLIC_REGISTRY_PREFIX)) {
      violations.push({
        rule: 'INV-2',
        file: '.npmrc',
        message: `Private or non-public npm registry configured: "${trimmed}".`,
      });
    }
  }
}

function walkSourceFiles(dir: string, rootDir: string, results: string[]): void {
  if (!fs.existsSync(dir)) {
    return;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, rootDir, results);
    } else if (entry.isFile() && /\.(?:ts|mts|js|mjs|cjs)$/.test(entry.name)) {
      results.push(path.relative(rootDir, full).split(path.sep).join('/'));
    }
  }
}

function checkSourceImports(rootDir: string, violations: IndependenceViolation[]): void {
  const srcDir = path.join(rootDir, 'src');
  const files: string[] = [];
  walkSourceFiles(srcDir, rootDir, files);
  for (const relPath of files) {
    const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
      const match = pattern.exec(content);
      if (match) {
        violations.push({
          rule: 'INV-2',
          file: relPath,
          message: `Forbidden Azure or Archon import reference: ${match[0]}.`,
        });
      }
    }
  }
}

export function checkIndependence(rootDir: string): IndependenceViolation[] {
  const violations: IndependenceViolation[] = [];
  checkPackageJson(rootDir, violations);
  checkPackageLock(rootDir, violations);
  checkNpmrc(rootDir, violations);
  checkSourceImports(rootDir, violations);
  return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const violations = checkIndependence(rootDir);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`[${v.rule}] ${v.file}: ${v.message}`);
    }
    process.exitCode = 1;
  } else {
    console.log('INV-2 independence check passed: 0 violations.');
  }
}
