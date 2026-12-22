import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureDelta } from '../../development/delta.js';
import { assertMixedPatch, mixedCheckout } from './delta-fixture.js';

// Inject a fault only after real Git has applied the patch outside its database.
let afterApply: ((base: string) => void) | undefined;
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync(command: string, args: string[], options: { cwd: string }) {
      const result = actual.spawnSync(command, args, options);
      if (result.status === 0 && args.includes('--no-index')) afterApply?.(options.cwd);
      return result;
    },
  };
});

describe('Delta C-10 A-05', () => {
  let f: ReturnType<typeof mixedCheckout>;
  beforeEach(() => { f = mixedCheckout(); });
  afterEach(() => {
    afterApply = undefined;
    f.cleanup();
  });

  it('runs the standalone Node entry point directly and through a directory link', () => {
    const driver = join(f.root, 'driver');
    const alias = join(f.root, 'alias');
    mkdirSync(driver);
    f.write('driver/delta.ts', readFileSync('tests/development/delta.ts'));
    symlinkSync(driver, alias, 'junction');
    const run = (dir: string, pin: string) => spawnSync(process.execPath, [join(dir, 'delta.ts'), pin, f.added], {
      cwd: f.root, encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    for (const dir of [driver, alias]) {
      const result = run(dir, f.pin);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`Delta verified: ${f.pin}, ${f.expected.length} files,`);
    }
    const refused = run(alias, '0'.repeat(40));
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('pinned HEAD');
    expect(refused.stdout).toBe('');
    rmSync(alias);
    rmSync(driver, { recursive: true });
    f.unchanged();
  });

  it('exports exact pinned blobs and replays only the selected final bytes, paths and modes', () => {
    const delta = captureDelta(f.root, f.pin, [f.added]);
    expect(delta.pin).toBe(f.pin);
    expect(new Map(delta.baseline.map(file => [file.path, file.bytes]))).toEqual(f.before);
    expect(delta.baseline.find(file => file.path === 'omit.txt')?.mode).toBe('100755');
    expect(delta.expected).toEqual(f.expected);
    assertMixedPatch(delta.patch);
    f.unchanged();
  });

  it('rejects a wrong pin, missing or ignored addition and ambiguous selections', () => {
    expect(() => captureDelta(f.root, '0'.repeat(40), [])).toThrow('pinned HEAD');
    for (const path of ['missing.txt', 'ignored.txt']) {
      expect(() => captureDelta(f.root, f.pin, [path])).toThrow('missing or ignored intended addition');
    }
    for (const path of [f.added.toUpperCase(), f.added, '../escape', '.git/config', 'dir\\file', 'aux.txt']) {
      expect(() => captureDelta(f.root, f.pin, [f.added, path])).toThrow('ambiguous path');
    }
    f.unchanged();
  });

  it('refuses a linked parent instead of reading an unselected file', () => {
    mkdirSync(join(f.root, 'other'));
    f.write('other/data', 'private-canary');
    symlinkSync(join(f.root, 'other'), join(f.root, 'link'), 'junction');
    expect(() => captureDelta(f.root, f.pin, ['link/data'])).toThrow(/ambiguous|missing|Git operation failed/);
  });

  it('refuses changed source bytes and preserves the concurrent edit', () => {
    const path = join(f.root, 'edit.txt');
    const index = readFileSync(join(f.root, '.git/index'));
    afterApply = () => f.write('edit.txt', 'new bytes');
    expect(() => captureDelta(f.root, f.pin, [f.added])).toThrow('source changed during capture');
    expect(readFileSync(path, 'utf8')).toBe('new bytes');
    expect(readFileSync(join(f.root, '.git/index'))).toEqual(index);
  });

  it.each(['omitted addition', 'lossy conversion', 'extra metadata'])('refuses %s after apply and cleans up', fault => {
    let applied = '';
    afterApply = base => {
      applied = base;
      if (fault === 'omitted addition') rmSync(join(base, f.added));
      if (fault === 'lossy conversion') writeFileSync(join(base, 'edit.txt'), 'staged\nfurther\n');
      if (fault === 'extra metadata') mkdirSync(join(base, '.git'));
    };
    expect(() => captureDelta(f.root, f.pin, [f.added])).toThrow(/applied/);
    expect(applied).not.toBe('');
    expect(() => readFileSync(join(applied, 'edit.txt'))).toThrow(/ENOENT/);
    f.unchanged();
  });
});
