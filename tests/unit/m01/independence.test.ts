import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseInitialRosterIds } from '../../../src/auth/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      results.push(full);
    }
  }
  return results;
}

describe('M-01 check independence: no Archon or Azure runtime dependency', () => {
  it('declares no Azure or legacy Archon packages in package.json', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    for (const dep of allDeps) {
      expect(dep.toLowerCase()).not.toMatch(/azure|@azure\/|msal|archon/);
    }
  });

  it('contains no Azure SDK or legacy Archon imports in src/', () => {
    const files = collectTsFiles(path.join(REPO_ROOT, 'src'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/from\s+['"]@azure\//i);
      expect(content).not.toMatch(/from\s+['"][^'"]*azure/i);
      expect(content).not.toMatch(/azure\.com|windows\.net|keyvault/i);
    }
  });

  it('enforces exactly two distinct positive numeric GitHub IDs in the initial roster', () => {
    expect(parseInitialRosterIds([1001, 1002])).toEqual([1001, 1002]);
    expect(parseInitialRosterIds(['2001', '2002'])).toEqual([2001, 2002]);

    expect(() => parseInitialRosterIds([])).toThrow();
    expect(() => parseInitialRosterIds([1001])).toThrow();
    expect(() => parseInitialRosterIds([1001, 1002, 1003])).toThrow();
    expect(() => parseInitialRosterIds([1001, 1001])).toThrow();
    expect(() => parseInitialRosterIds(['alice', 'bob'])).toThrow();
    expect(() => parseInitialRosterIds([0, 1002])).toThrow();
    expect(() => parseInitialRosterIds([-1, 1002])).toThrow();
  });
});
