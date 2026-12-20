import assert from 'node:assert/strict';

export function fake(reply, offered = []) {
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
        sessionId: 'synthetic',
        rpc: { tools: {
          async initializeAndValidate() {},
          async getCurrentMetadata() { return { tools: offered }; }
        } },
        on(listener) { emit = listener; },
        async sendAndWait({ prompt }) {
          return { data: { content: await reply(JSON.parse(prompt), emit) } };
        }
      };
    },
    async deleteSession() {},
    async stop() { return []; }
  });
}
