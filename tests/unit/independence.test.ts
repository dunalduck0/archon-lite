import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkIndependence } from '../../scripts/check-independence.js';

describe('INV-2 independence check', () => {
  const tempDirs: string[] = [];

  function makeTempRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archon-lite-inv2-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes on the clean repository using public npm sources with no Azure or Archon dependencies', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const violations = checkIndependence(repoRoot);
    expect(violations).toEqual([]);
  });

  it('fails when an Azure SDK dependency is introduced in package.json', () => {
    const dir = makeTempRepo();
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        dependencies: { '@azure/identity': '^4.0.0' },
      }),
    );

    const violations = checkIndependence(dir);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.message.includes('@azure/identity'))).toBe(true);
  });

  it('fails when Archon code or an Archon package is imported', () => {
    const dir = makeTempRepo();
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        dependencies: { '@health-futures/archon': '^1.0.0' },
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'bad.ts'),
      "import { something } from 'archon/server';\nexport const x = something;\n",
    );

    const violations = checkIndependence(dir);
    expect(violations.some((v) => v.message.includes('@health-futures/archon'))).toBe(true);
    expect(violations.some((v) => v.message.includes('archon/server'))).toBe(true);
  });

  it('fails when package-lock.json or .npmrc references a private feed', () => {
    const dir = makeTempRepo();
    fs.writeFileSync(
      path.join(dir, 'package-lock.json'),
      JSON.stringify({
        packages: {
          'node_modules/pg': {
            resolved: 'https://pkgs.dev.azure.com/org/_packaging/feed/npm/registry/pg/-/pg-8.0.0.tgz',
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(dir, '.npmrc'),
      'registry=https://pkgs.dev.azure.com/org/_packaging/feed/npm/registry/\n',
    );

    const violations = checkIndependence(dir);
    expect(violations.some((v) => v.file === 'package-lock.json')).toBe(true);
    expect(violations.some((v) => v.file === '.npmrc')).toBe(true);
  });
});
