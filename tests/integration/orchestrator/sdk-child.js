// Scripted CLI peer. The real SDK spawns this file with its normal stdio transport.
import { Buffer } from 'node:buffer';
import { appendFileSync } from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';

const record = value => appendFileSync(new URL('trace', import.meta.url), JSON.stringify(value) + '\n');
const send = message => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
let sessionId;
let scenario;
let turn = 0;
let waiting;
let first;
let firstResult;
const event = (type, data) => {
  const entry = { type, id: `${turn}-${type}`, data };
  send({ method: 'session.event', params: { sessionId, event: entry } });
  return entry;
};

function handle({ method, params, id }) {
  const reply = result => send({ id, result });
  const reject = () => send({ id, error: { code: -32000, message: 'PRIVATE_CHILD_DETAIL' } });
  record(method);
  switch (method) {
    case 'connect':
      record({
        home: process.env.COPILOT_HOME,
        isolated: process.cwd() === process.env.HOME && process.cwd() === process.env.COPILOT_HOME,
        empty: process.env.COPILOT_DISABLE_KEYTAR === '1',
        stdio: process.argv.includes('--stdio') && process.argv.includes('--no-auto-login'),
        assigned: Boolean(process.env.COPILOT_SDK_AUTH_TOKEN),
        inherited: Boolean(process.env.GITHUB_TOKEN || process.env.DATABASE_URL || process.env.NODE_OPTIONS),
      });
      return reply({ protocolVersion: 3 });
    case 'status.get':
      return reply({ version: process.argv[1].endsWith('wrong.js') ? '1.0.111' : '1.0.112', protocolVersion: 3 });
    case 'session.create':
      sessionId = params.sessionId;
      scenario = params.model;
      record({ tools: params.tools, allow: params.availableTools, instructions: params.systemMessage });
      if (!params.tools?.length) return reject();
      return reply({ sessionId });
    case 'session.options.update':
      record({ skipInstructions: params.skipCustomInstructions });
      return reply({});
    case 'session.tools.initializeAndValidate':
      return reply({});
    case 'session.tools.getCurrentMetadata':
      if (scenario === 'external') return reply({ tools: [{ name: 'read_file', mcpServerName: 'sql' }] });
      if (scenario === 'during' && turn === 1) {
        waiting = id;
        return event('external_tool.requested', {
          sessionId, requestId: 'between', toolCallId: 'between', toolName: 'read_file', arguments: first,
        });
      }
      return reply({ tools: scenario === 'extra' ? [{ name: 'read_file' }, { name: 'shell' }] : [{ name: 'read_file' }] });
    case 'session.sendAndWait': {
      if (params.sessionId !== sessionId) return reject();
      turn++;
      record({ binding: params.clientTurnId });
      if (scenario === 'stall') return;
      if (scenario === 'reject') return reject();
      waiting = id;
      event('user.message', { clientTurnId: params.clientTurnId, content: params.prompt });
      const args = { path: params.prompt };
      if (scenario === 'identity') args.actor = 'untrusted';
      // Inject stale A arguments during B, not a claim about runtime behavior.
      if (turn === 1) first = args;
      event('external_tool.requested', {
        sessionId, requestId: `req-${turn}`, toolCallId: `call-${turn}`, toolName: 'read_file',
        arguments: scenario === 'late' && turn === 2 ? first : args,
      });
      return;
    }
    case 'session.tools.handlePendingToolCall': {
      record(params.error ? 'refused' : 'answered');
      reply({});
      if (params.requestId === 'between') return send({ id: waiting, result: { tools: [{ name: 'read_file' }] } });
      const completed = () => event('external_tool.completed', { requestId: params.requestId });
      if (scenario !== 'unsettled' && scenario !== 'idle-first') completed();
      if (turn === 1) firstResult = params.result;
      const content = scenario === 'stale-result' ? firstResult : params.result;
      const response = event('assistant.message', { content: content ?? 'refused' });
      const aborted = scenario === 'aborted';
      const idle = scenario === 'no-idle' ? undefined : event('session.idle', { aborted });
      if (scenario === 'idle-first') completed();
      return send({ id: waiting, result: { response, aborted, completionEventId: idle?.id } });
    }
    case 'session.tools.listPendingRequests':
      return reply({ items: scenario === 'pending' ? [{ requestId: 'outstanding' }] : [] });
    case 'session.detach':
      return reply({ success: true });
    default:
      return reject();
  }
}

let input = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    const boundary = input.indexOf('\r\n\r\n');
    if (boundary < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(input.toString('ascii', 0, boundary))[1]);
    const end = boundary + 4 + length;
    if (input.length < end) return;
    handle(JSON.parse(input.toString('utf8', boundary + 4, end)));
    input = input.subarray(end);
  }
});
