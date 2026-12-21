import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { Writable } from 'node:stream';

const [mode, report, stdio, supervisor, role, control, , ...args] = process.argv.slice(2);
const child = spawn(process.execPath, [stdio, supervisor, role, control, String(process.pid), ...args],
  { stdio: ['pipe', 'pipe', 'ignore'], env: process.env });
const prompt = mode === 'joined' || mode === 'joined-ack' ? 'Synthetic joined request 🐈' : 'synthetic runner investigation prompt';
const reply = 'synthetic runner investigation reply';
let sends = 0, acknowledgments = 0, exact = true, user = false, assistant = false, idle = false;
let sendId: unknown, pinId: unknown, restrictionId: unknown;
const requests = new Map<unknown, { method: string; workspace: unknown; sessionId: unknown }>();
const checks: string[] = [];
const publish = () => writeFileSync(report, JSON.stringify({ sends, acknowledgments, exact, user, assistant, idle, checks }),
  { mode: 0o600 });
publish();

const record = (input: unknown): Record<string, unknown> | undefined =>
  input && typeof input === 'object' && !Array.isArray(input) ? Object.fromEntries(Object.entries(input)) : undefined;
function relay(direction: string, to: Writable, observe: (message: Record<string, unknown>) => boolean | Buffer) {
  let pending = Buffer.alloc(0);
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      try {
        pending = Buffer.concat([pending, chunk]);
        let boundary: number;
        while ((boundary = pending.indexOf('\r\n\r\n')) !== -1) {
          const bytes = Number(/^Content-Length: (\d+)(?:\r\n|$)/im.exec(pending.subarray(0, boundary).toString())?.[1]);
          if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 2_000_000) throw Error('header');
          const end = boundary + 4 + bytes;
          if (end > pending.length) break;
          const frame = pending.subarray(0, end);
          const message = record(JSON.parse(frame.subarray(boundary + 4).toString('utf8')));
          if (!message) throw Error('object');
          const output = observe(message);
          if (output) to.write(output === true ? frame : output);
          pending = pending.subarray(end);
        }
        if (pending.length > 2_000_512) throw Error();
        done();
      } catch (error) {
        checks.push(`frame-${direction}-${error instanceof Error && error.message === 'header' ? 'header' : 'body'}`);
        publish();
        done(new Error('wire observation failed'));
      }
    },
  }).on('error', () => { child.stdin.destroy(); process.exitCode = 1; });
}

function replace(message: Record<string, unknown>, fields: Record<string, unknown>) {
  const body = JSON.stringify({ ...message, result: { ...record(message.result), ...fields } });
  return Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

process.stdin.pipe(relay('in', child.stdin, message => {
  if (message.method === 'status.get') pinId = message.id;
  if (message.method === 'session.permissions.getMode') restrictionId = message.id;
  const params = record(message.params);
  if (typeof message.method === 'string' && message.id !== undefined) requests.set(message.id,
    { method: message.method, workspace: params?.workingDirectory ?? params?.cwd, sessionId: params?.sessionId });
  if (typeof message.method === 'string' && /^[a-z.]+$/i.test(message.method)) {
    checks.push(`req-${message.method.toLowerCase().replaceAll('.', '-')}`);
    publish();
  }
  if (params && 'prompt' in params) {
    sends++;
    exact &&= message.method === 'session.send' && params.prompt === prompt;
    sendId = message.id;
    publish();
  }
  return true;
}));
process.stdin.on('end', () => child.stdin.end());
child.stdout.pipe(relay('out', process.stdout, message => {
  const request = requests.get(message.id);
  const result = record(message.result);
  if (request) {
    requests.delete(message.id);
    if (record(message.error)) checks.push(`err-${request.method.toLowerCase().replaceAll('.', '-')}`);
    if (request.method === 'session.create') {
      checks.push(`create${!!result}:${result?.sessionId === request.sessionId}`);
    } else if (request.method === 'session.metadata.snapshot') {
      checks.push(`snapshot${result?.isRemote === false}:${result?.enableConfigDiscovery !== true}:${result?.workingDirectory === `${control}/../runtime/work` || result?.workingDirectory === control.replace(/\/control$/, '/runtime/work')}`);
    } else if (request.method === 'session.metadata.getWorkingDirectoryContext') {
      checks.push(`context${result?.cwd === request.workspace}:${result?.gitRoot === undefined && result?.repository === undefined && result?.branch === undefined}`);
    } else if (request.method === 'session.permissions.getMode') {
      checks.push(`mode${result?.mode === 'manual'}`);
    } else if (request.method === 'session.permissions.getAllowAll') {
      checks.push(`allow${result?.active === false}:${result?.autoApproval === false}:${result?.approveAllTools !== true}:${record(result?.baseline)?.tools === false}:${record(result?.baseline)?.paths === false}:${record(result?.baseline)?.urls === false}`);
    } else if (request.method.startsWith('session.') && (request.method.includes('mcp') || request.method.includes('tools') ||
        request.method.includes('ermission'))) {
      checks.push(`restriction${!!result}:${Array.isArray(result?.tools) ? result.tools.length : Array.isArray(result?.servers) ? result.servers.length : '-'}`);
    }
    publish();
  }
  if (mode === 'pin' && pinId !== undefined && message.id === pinId) return replace(message, { version: '0.0.0' });
  if (mode === 'restriction' && restrictionId !== undefined && message.id === restrictionId) {
    return replace(message, { mode: 'autopilot' });
  }
  if (sendId !== undefined && message.id === sendId) {
    if (typeof record(message.result)?.messageId === 'string') acknowledgments++;
    publish();
    if (mode === 'ack' || mode === 'joined-ack') return false;
  }
  if (message.method === 'session.event') {
    const event = record(record(message.params)?.event);
    if (event?.type === 'user.message') user ||= record(event.data)?.content === prompt;
    if (event?.type === 'assistant.message') assistant ||= record(event.data)?.content === reply;
    if (event?.type === 'session.idle') idle = true;
    if (user || assistant || idle) publish();
  }
  return true;
}));
child.stdin.on('error', () => undefined);
child.on('error', () => { process.exitCode = 1; process.stdin.destroy(); });
child.on('close', (code, signal) => {
  checks.push(`exit-${code ?? signal?.toLowerCase() ?? 'none'}`);
  publish();
  process.stdin.destroy();
});
