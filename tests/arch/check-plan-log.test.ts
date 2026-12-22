import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPlanLog, readPlanHistory } from '../../scripts/check-plan-log.js';

const heading = '## Progress log\n\n';
const history = '- Started\n  Details\n- Done';
const base = `Status: draft\n${heading}${history}\n\n## Notes\nOld notes\n`;

describe('plan progress history', () => {
  it('allows changes outside the log, CRLF checkouts and multiple appended entries', () => {
    const current = `Status: approved\n${heading}${history}\n- New\n- More\n\n## Notes\nRevised\n`;
    expect(() => checkPlanLog(base, current.replaceAll('\n', '\r\n'))).not.toThrow();
    expect(() => checkPlanLog(base, heading + history)).not.toThrow();
  });

  it('allows a plan restored from a base where it did not exist', () => {
    expect(() => checkPlanLog(null, heading + history)).not.toThrow();
    expect(() => checkPlanLog(null, heading + 'Status: draft')).toThrow(/Progress log/);
  });

  it('finds the last plan history before a deletion', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'archon-plan-log-'));
    const git = (args: string[]) => execFileSync('git', args, { cwd: root });
    try {
      git(['init', '--quiet']);
      git(['config', 'user.email', 'test@example.invalid']);
      git(['config', 'user.name', 'Test']);
      mkdirSync(path.join(root, 'docs/exec-plans/active'), { recursive: true });
      writeFileSync(path.join(root, 'docs/exec-plans/active/plan.md'), base);
      git(['add', '.']);
      git(['commit', '--quiet', '-m', 'add plan']);
      rmSync(path.join(root, 'docs/exec-plans/active/plan.md'));
      git(['add', '.']);
      git(['commit', '--quiet', '-m', 'delete plan']);
      expect(readPlanHistory('HEAD', root)).toBe(base);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['edit', '- Started\n  Details \n- Done'],
    ['deletion', '- Started\n  Details'],
    ['reordering', '- Done\n- Started\n  Details'],
    ['insertion', '- Started\n  Details\n- Extra\n- Done'],
    ['last-line extension', history + ' now'],
    ['continuation', history + '\n  More details'],
  ])('rejects historical %s', (_, changed) => {
    expect(() => checkPlanLog(base, heading + changed)).toThrow(/Progress log/);
  });

  it('rejects missing or ambiguous log sections', () => {
    expect(() => checkPlanLog(base, '## Notes\n')).toThrow(/exactly one/);
    expect(() => checkPlanLog(base, base + heading)).toThrow(/exactly one/);
  });
});
