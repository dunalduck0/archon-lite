import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const repo = option('--repo') || 'dunalduck0/archon-lite-arena-c5';
const reviewer = option('--reviewer') || 'github-actions[bot]';
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[A-Za-z0-9_.-]+(?:\[[A-Za-z0-9_.-]+\])?$/.test(reviewer)) throw new Error('Provide an explicit owner/repo and GitHub reviewer.');
if (reviewer !== 'github-actions[bot]') throw new Error('The fixture reviewer workflow posts as github-actions[bot].');
const gh = async args => {
  const result = await execute('gh', args, { maxBuffer: 1024 * 1024 });
  return result.stdout.trim();
};
const template = fileURLToPath(new URL('./scratch-repo/', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'c5-scratch-'));
try {
  const state = JSON.parse(await gh(['repo', 'view', repo, '--json', 'isEmpty,defaultBranchRef,visibility']));
  assert.equal(state.visibility, 'PUBLIC');
  if (state.isEmpty) {
    await gh(['repo', 'clone', repo, temporary]);
    await execute('git', ['-C', temporary, 'checkout', '-b', 'main']);
    await cp(template, temporary, { recursive: true, force: true });
    await execute('git', ['-C', temporary, 'add', '.']);
    await execute('git', ['-C', temporary, '-c', 'user.name=Copilot App', '-c', 'user.email=223556219+Copilot@users.noreply.github.com', 'commit', '-m', 'Initialize c5 disposable GitHub fixture', '-m', 'Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>']);
    await execute('git', ['-C', temporary, 'push', 'origin', 'main']);
    console.log(`SCRATCH ${repo} seeded main`);
  } else {
    assert.equal(state.defaultBranchRef?.name, 'main');
    console.log(`SCRATCH ${repo} existing main; seed not overwritten`);
  }
  const protection = { required_status_checks: { strict: true, contexts: ['test'] }, enforce_admins: true, required_pull_request_reviews: { dismiss_stale_reviews: true, require_code_owner_reviews: false, required_approving_review_count: 1 }, restrictions: null, allow_force_pushes: false, allow_deletions: false };
  if (args.includes('--protection')) {
    const { spawn } = await import('node:child_process');
    await new Promise((resolve, reject) => {
      const child = spawn('gh', ['api', '-X', 'PUT', `repos/${repo}/branches/main/protection`, '--input', '-'], { stdio: ['pipe', 'inherit', 'inherit'] });
      child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Branch protection exited ${code}`))); child.stdin.end(JSON.stringify(protection));
    });
    console.log(`SCRATCH ${repo} protection: test; 1 approval; stale reviews dismissed; up-to-date; reviewer=${reviewer}`);
  }
} finally { await rm(temporary, { recursive: true, force: true }); }
