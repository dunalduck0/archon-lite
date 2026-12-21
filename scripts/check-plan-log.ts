import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const plan = 'docs/exec-plans/active/plan.md';

function progressLog(text: string, source: string): string[] {
  const lines = text.split(/\r?\n/);
  const headings = lines.flatMap((line, i) => /^ {0,3}##[ \t]+Progress log[ \t]*$/.test(line) ? [i] : []);
  const [start] = headings;
  if (start === undefined || headings.length !== 1) {
    throw new Error(`${plan} (${source}): expected exactly one "## Progress log" heading.`);
  }

  const end = lines.findIndex((line, i) => i > start && /^ {0,3}#{1,2}(?:[ \t]|$)/.test(line));
  const log = lines.slice(start + 1, end === -1 ? undefined : end);
  while (log.at(-1) === '') log.pop();
  return log;
}

export function checkPlanLog(base: string | null, current: string): void {
  const history = base === null ? [] : progressLog(base, 'base');
  const log = progressLog(current, 'working tree');
  const changed = history.findIndex((line, i) => line !== log[i]);
  if (changed !== -1) {
    throw new Error(
      `${plan}: Progress log is append-only. Restore line ${changed + 1} below the heading and all other historical lines verbatim; append new entries at the end.`,
    );
  }
  const firstAddition = log.slice(history.length).find(line => line !== '');
  if (firstAddition !== undefined && !firstAddition.startsWith('- ')) {
    throw new Error(`${plan}: start a new Progress log entry with "- " instead of extending the last entry.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const base = process.argv[2];
    if (!base) throw new Error('Usage: npm run check:plan-log -- <base-commit>');
    execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], { stdio: 'ignore' });
    const baseEntry = execFileSync('git', ['ls-tree', base, '--', plan], { encoding: 'utf8' }).trim();
    const original = baseEntry.length === 0
      ? null
      : execFileSync('git', ['cat-file', 'blob', `${base}:${plan}`], { encoding: 'utf8' });
    checkPlanLog(original, readFileSync(plan, 'utf8'));
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
