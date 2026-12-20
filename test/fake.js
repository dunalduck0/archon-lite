import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export function fake(reply, offered = [], abort = () => {}) {
  return options => ({
    async createSession(config) {
      assert.equal(options.mode, 'empty');
      assert.deepEqual(config.availableTools, []);
      assert.deepEqual(config.excludedTools, ['builtin:*', 'mcp:*', 'custom:*']);
      assert.equal(config.enableConfigDiscovery, false);
      assert.equal(config.infiniteSessions.enabled, false);
      assert.equal(config.onPermissionRequest({ kind: 'write' }).kind, 'denied-interactively-by-user');
      assert.equal(config.hooks.onPreToolUse({}).permissionDecision, 'deny');
      let emit;
      return {
        sessionId: randomUUID(),
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: offered }; }
        } },
        on(listener) { emit = listener; },
        abort,
        async sendAndWait({ prompt, invoke, repositoryId }) {
          const content = await reply(JSON.parse(prompt), emit, invoke, this.sessionId, repositoryId);
          return typeof content === 'string' ? { data: { content } } : content;
        }
      };
    },
    async deleteSession() {},
    async stop() { return []; }
  });
}
