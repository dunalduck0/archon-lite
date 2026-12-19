import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Only the model is scripted here. The bundled runtime must carry the conversation. */
export async function startLoopbackModel() {
  const exchanges: string[] = [];
  const history: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      assert(req.method === 'POST' && req.url === '/v1/chat/completions');
      assert(!req.headers.authorization && !req.headers['api-key'] && !req.headers['x-api-key']);
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        assert(body.length < 64_000);
      }
      const input: unknown = JSON.parse(body);
      assert(object(input) && input.model === 'probe-model');
      assert(Array.isArray(input.tools) && input.tools.length === 1);
      const tool: unknown = input.tools[0];
      assert(object(tool) && object(tool.function) && tool.function.name === 'read_file');
      assert(Array.isArray(input.messages) && exchanges.length < 4);
      const last: unknown = input.messages.at(-1);
      const call = exchanges.length % 2 === 0;
      assert(object(last) && typeof last.content === 'string');
      assert(last.role === 'user' || last.role === 'tool');
      assert.equal(last.role, call ? 'user' : 'tool');
      // The runtime may prefix a user message with the current date.
      const value = last.content.match(/[0-9a-f-]{36}$/)?.[0];
      assert(value && !history.includes(value));
      const prior = JSON.stringify(input.messages.slice(0, -1));
      assert(history.every(previous => prior.includes(previous)));
      history.push(value);
      exchanges.push(last.role);
      const message = call ? {
        role: 'assistant', content: null,
        tool_calls: [{
          id: `call_${exchanges.length}`, type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: value }) },
        }],
      } : { role: 'assistant', content: value };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: `chatcmpl-${exchanges.length}`, object: 'chat.completion', model: input.model, created: 1,
        choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
      }));
    } catch {
      exchanges.push('unexpected-request');
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  return {
    port: address.port, exchanges,
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}
