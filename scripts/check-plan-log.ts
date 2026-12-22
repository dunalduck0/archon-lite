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

export function readPlanHistory(base: string, cwd = process.cwd()): string | null {
  execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], {
    cwd,
    stdio: 'ignore',
  });
  const commits = execFileSync('git', ['rev-list', base, '--', plan], {
    cwd,
    encoding: 'utf8',
  }).trim().split(/\r?\n/).filter(Boolean);
  for (const commit of commits) {
    const entry = execFileSync('git', ['ls-tree', commit, '--', plan], {
      cwd,
      encoding: 'utf8',
    }).trim();
    if (!entry) continue;
    return execFileSync('git', ['cat-file', 'blob', `${commit}:${plan}`], {
      cwd,
      encoding: 'utf8',
    });
  }
  return null;
}

function isHistoryPrefix(older: string, newer: string): boolean {
  const history = progressLog(older, 'candidate base');
  const later = progressLog(newer, 'feature parent');
  return history.every((line, index) => line === later[index]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const base = process.argv[2];
    if (!base) throw new Error('Usage: npm run check:plan-log -- <base-commit>');
    const head = process.argv[3] ?? 'HEAD';
    const baseEntry = execFileSync('git', ['ls-tree', base, '--', plan], {
      encoding: 'utf8',
    }).trim();
    let original = baseEntry ? readPlanHistory(base) : null;
    if (!baseEntry || original) {
      let parent: string | null = null;
      try {
        parent = execFileSync('git', ['rev-parse', '--verify', `${head}^`], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      } catch {
        // A first commit with no plan in its base has no prior history to compare.
      }
      const featureParent = parent ? readPlanHistory(parent) : null;
      if (
        featureParent !== null
        && (original === null || !isHistoryPrefix(original, featureParent))
      ) {
        original = featureParent;
      }
      if (original === null) original = readPlanHistory(base);
    }
    checkPlanLog(original, readFileSync(plan, 'utf8'));
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
