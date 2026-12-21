import { scratchAuthors, scratchRepositories } from './index.js';

// One-time import of the already-recorded v1.11 result. Not a GitHub read and not a tool fallback.
export const recordedRepositoryResult = Object.freeze({
  author: '51274745',
  login: 'dunalduck0',
  repository: 'dunalduck0/archon-lite-arena',
  branch: 'main',
  sha: '95c1b492b4fe038317ae32aaa50712eefe0011e2',
  readme: 'README.md'
});

export const storedPrompt = 'Use only read_stored_repository and return its stored result.';
export const storedToolName = 'read_stored_repository';

function safeBranch(value) {
  if (typeof value !== 'string' || !value || value.length > 250) return null;
  if (value === 'HEAD' || value.includes('..') || value.includes('//') || value.startsWith('-') ||
      value.startsWith('/') || value.endsWith('/')) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(value)) return null;
  if (/https?:|bearer|token|gho_|github_pat|@|\s/i.test(value)) return null;
  return value;
}

function safeSha(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) return null;
  return value;
}

function readmeEntry(name) {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.includes('..')) return false;
  if (/https?:|bearer|token|gho_|github_pat|@|\s/i.test(name)) return false;
  return name === 'README.md' || name.endsWith('/README.md');
}

export function recordedImport() {
  const row = recordedRepositoryResult;
  if (scratchAuthors[row.author] !== row.login) throw Error('Repository denied');
  if (scratchRepositories[row.login] !== row.repository) throw Error('Repository denied');
  return {
    author: row.author,
    login: row.login,
    repository: row.repository,
    branch: row.branch,
    sha: row.sha,
    readme: row.readme
  };
}

export function presentStored(row) {
  const bound = recordedRepositoryResult;
  if (!row) return { ok: false, stopped: 'missing' };
  if (String(row.author) !== bound.author || row.login !== bound.login || row.repository !== bound.repository) {
    return { ok: false, stopped: 'foreign' };
  }
  const branch = safeBranch(row.branch);
  const sha = safeSha(row.sha);
  const readme = readmeEntry(row.readme) ? row.readme : null;
  if (!branch || !sha || !readme) return { ok: false, stopped: 'withheld' };
  return { ok: true, branch, sha, readme };
}

export function storedMatch(fields, expected = recordedRepositoryResult) {
  return fields?.ok === true && fields.branch === expected.branch &&
    fields.sha === expected.sha && fields.readme === expected.readme;
}
