import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { databaseRestart, liveRefresh, status } from './ubuntu.js';
import { aliceRepository } from './scratch.js';

export const morningId = 'c5-78dc4bdcc6094e38b08bc9308f4ac5b0';
export const morningProfile = () => join(tmpdir(), `c5-morning-${createHash('sha256').update(resolve(fileURLToPath(new URL('..', import.meta.url)))).digest('hex').slice(0, 16)}`);
export const morningEvidence = () => join(tmpdir(), `${basename(morningProfile())}-evidence.log`);
const account = value => ['alice', 'bob'].includes(value);
const flags = new Set(['--id', '--head', '--sha', '--session', '--number', '--reviewer', '--event', '--body', '--browser-timeout', '--refresh', '--restart', '--stop', '--signin', '--account', '--alice-head', '--alice-sha', '--bob-head', '--bob-sha']);
const valueFlags = new Set(['--id', '--head', '--sha', '--session', '--number', '--reviewer', '--event', '--body', '--browser-timeout', '--account', '--alice-head', '--alice-sha', '--bob-head', '--bob-sha']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const head = /^c5\/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const sha = /^[a-f0-9]{40}$/i;
const actionFlags = {
  signin: new Set(['--id', '--account', '--browser-timeout', '--refresh', '--restart']),
  preflight: new Set(['--id', '--account', '--alice-head', '--alice-sha', '--bob-head', '--bob-sha']),
  request: new Set(['--id', '--head', '--sha', '--reviewer', '--browser-timeout', '--refresh', '--restart']),
  merge: new Set(['--id', '--session', '--number', '--browser-timeout', '--refresh', '--restart']),
  bob: new Set(['--id', '--head', '--sha', '--session', '--browser-timeout', '--refresh', '--restart', '--stop', '--signin']),
  alice: new Set(['--id', '--head', '--sha', '--session', '--browser-timeout', '--refresh', '--restart', '--signin']),
  review: new Set(['--number', '--event', '--body']),
  refresh: new Set(['--id']), cleanup: new Set(['--id'])
};
export function morningOptions(args = []) {
  const [action, ...rest] = args;
  if (!['signin', 'preflight', 'request', 'merge', 'bob', 'alice', 'review', 'refresh', 'cleanup'].includes(action)) throw new Error('Use morning signin|preflight|request|merge|bob|alice|review|refresh|cleanup.');
  if (action === 'signin' && !rest.length) throw new Error('Morning signin requires alice or bob.');
  let selected; let index = 0;
  if (['signin', 'preflight'].includes(action) && rest[0] && !rest[0].startsWith('--')) { selected = rest[index++]; if (!account(selected)) throw new Error('Morning account must be alice or bob.'); }
  const options = { action, id: morningId, ...(selected ? { account: selected } : {}) };
  const seen = new Set();
  while (index < rest.length) {
    const flag = rest[index++];
    if (!flags.has(flag)) throw new Error(`Unsupported morning flag: ${flag}`);
    if (!actionFlags[action].has(flag)) throw new Error(`Morning ${action} does not accept ${flag}.`);
    if (seen.has(flag) || flag === '--account' && selected) throw new Error(`Duplicate ${flag}.`);
    seen.add(flag);
    if (valueFlags.has(flag)) {
      const value = rest[index++];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}.`);
      options[flag.slice(2)] = value;
    } else options[flag.slice(2)] = true;
  }
  if (!/^c5-[a-f0-9]{32}$/.test(options.id)) throw new Error('Invalid owned deployment ID.');
  if (options.head && !head.test(options.head) || options.sha && !sha.test(options.sha)) throw new Error('Invalid disposable head or exact SHA.');
  if (options.session && !uuid.test(options.session)) throw new Error('Invalid morning session ID.');
  if (options.head && !options.sha || options.sha && !options.head) throw new Error('Morning head requires its exact --sha.');
  if (options['browser-timeout'] && (!/^\d+$/.test(options['browser-timeout']) || Number(options['browser-timeout']) < 1000 || Number(options['browser-timeout']) > 900000)) throw new Error('Invalid browser timeout.');
  if (options.account && !account(options.account)) throw new Error('Morning account must be alice or bob.');
  if (action === 'signin' && !selected && !options.account) throw new Error('Morning signin requires alice or bob.');
  if (action === 'request' && (!options.head || !options.sha)) throw new Error('Morning request requires an unused --head and exact --sha.');
  if (['bob', 'alice'].includes(action) && !(options.session || options.head && options.sha)) throw new Error('Morning follow requires --session or --head and --sha.');
  if (['bob', 'alice'].includes(action) && options.session && (options.head || options.sha)) throw new Error('Morning follow cannot combine --session with --head or --sha.');
  if (action === 'merge' && !options.session) throw new Error('Morning merge requires the --session from the request action.');
  if (action === 'review' && (!/^\d+$/.test(options.number || '') || !Number.isSafeInteger(Number(options.number)) || Number(options.number) < 1)) throw new Error('Morning review requires a positive --number.');
  if (action === 'review' && !['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(options.event || 'APPROVE')) throw new Error('Morning review event must be APPROVE, REQUEST_CHANGES or COMMENT.');
  if (action === 'merge' && options.number && (!/^\d+$/.test(options.number) || !Number.isSafeInteger(Number(options.number)) || Number(options.number) < 1)) throw new Error('Morning merge requires a positive --number.');
  return options;
}
export function morningCommand(options) {
  const { action, account: selected, ...values } = options;
  if (action === 'review') return ['gh', ['workflow', 'run', 'review', '-R', aliceRepository, '-f', `pr=${values.number}`, '-f', `event=${values.event || 'APPROVE'}`, '-f', `body=${values.body || 'c5 morning evidence'}`]];
  const args = ['test/ubuntu.js'];
  if (action === 'signin') args.push('--morning-signin', '--account', selected);
  if (action === 'preflight') args.push('--follow-preflight');
  if (action === 'request') args.push('--live-request');
  if (action === 'merge') args.push('--live-merge');
  if (action === 'bob' || action === 'alice') args.push(`--live-follow-${action}`);
  for (const [key, value] of Object.entries(values)) {
    if (key === 'reviewer') { if (action === 'request') args.push('--reviewer', value); continue; }
    if (key === 'event' || key === 'body' || key === 'number' && action !== 'merge') continue;
    if (key === 'id' || key === 'head' || key === 'sha' || key === 'session' || key === 'number' || key === 'browser-timeout' || key === 'alice-head' || key === 'alice-sha' || key === 'bob-head' || key === 'bob-sha') args.push(`--${key}`, value);
    else if (value === true) args.push(`--${key}`);
  }
  if (action === 'preflight' && selected) args.push('--account', selected);
  return [process.execPath, args];
}
export function morningTask(input, nonce) {
  if (!head.test(input.head || '') || !sha.test(input.sha || '') || !nonce) throw new Error('Invalid morning SDK task inputs.');
  const open = { requestId: randomUUID(), repository: aliceRepository, base: 'main', head: input.head, headSha: input.sha, title: `c5 live request ${nonce}` };
  const review = { requestId: randomUUID() };
  const question = { requestId: randomUUID() };
  return { open, review, question, task: `Use pr_open exactly once with ${JSON.stringify(open)}. When linked, call pr_review_request exactly once with intentId from pr_open and requestId "${review.requestId}". Even if the reviewer reports blocked or ineligible, then call session_question exactly once with ${JSON.stringify(question)} and text "After the operator confirms review and CI, answer to continue explicit pr_merge on the linked intent and exact head SHA. Do not follow or merge before that answer." Keep the original run waiting for the answer. Return only the linked PR URL. Nonce ${nonce}` };
}
export function safeMorningLine(action, line) {
  if (/^(?:PASS:|SIGNIN_REUSED |SIGNIN_VERIFIED |MORNING )/.test(line)) return true;
  if (action === 'preflight' && line.startsWith('{')) {
    try {
      const value = JSON.parse(line);
      const sensitive = node => node && typeof node === 'object' && Object.entries(node).some(([key, value]) => /token|credential|password|secret/i.test(key) || sensitive(value));
      return !sensitive(value);
    } catch { return false; }
  }
  return action === 'review' && new RegExp(`^https://github\\.com/${aliceRepository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/actions/runs/\\d+$`).test(line);
}
async function run(command, args, action) {
  const child = spawn(command, args, { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['inherit', 'pipe', 'inherit'], env: { ...process.env, C5_MORNING_PROFILE: '1' } });
  let pending = ''; const captured = [];
  const line = value => { if (safeMorningLine(action, value)) captured.push(value); };
  child.stdout.on('data', chunk => {
    const text = chunk.toString(); process.stdout.write(text); pending += text;
    const lines = pending.split(/\r?\n/); pending = lines.pop();
    for (const value of lines) line(value);
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', async code => {
      if (pending) line(pending);
      if (captured.length) {
        try {
          const path = morningEvidence();
          await appendFile(path, `${captured.join('\n')}\n`, { mode: 0o600 });
          console.log(`MORNING evidence ${path}`);
        } catch (error) { reject(error); return; }
      }
      resolve(code ?? 1);
    });
  });
}
async function main() {
  const options = morningOptions(process.argv.slice(2));
  if (options.id === morningId) {
    process.env.C5_ORIGIN ||= 'https://192.168.1.55:4501';
    process.env.PUBLIC_ORIGIN ||= process.env.C5_ORIGIN;
    process.env.C5_TLS_CA ||= `/home/copilot-dev/arena/c5/${morningId}-data/tls.crt`;
    process.env.TLS_CERT_FILE ||= process.env.C5_TLS_CA;
    process.env.TLS_KEY_FILE ||= `/home/copilot-dev/arena/c5/${morningId}-data/tls.key`;
    process.env.NODE_EXTRA_CA_CERTS ||= join(tmpdir(), 'c5-owned-tls.crt');
  }
  if (options.action === 'refresh') {
    const value = await liveRefresh(options.id);
    console.log(`MORNING refresh ${JSON.stringify(value)}`);
    return 0;
  }
  if (options.action === 'cleanup') {
    const deployment = await status(options.id);
    if (deployment.pid) throw new Error('Owned Web is still running; stop it explicitly before cleanup.');
    await rm(morningProfile(), { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    console.log('MORNING cleanup profile=true');
    return 0;
  }
  if (options.action !== 'review') {
    const deployment = await status(options.id);
    if (deployment.database?.allocated && !deployment.database.ready) await databaseRestart(options.id);
  }
  const [command, args] = morningCommand(options);
  return run(command, args, options.action);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
