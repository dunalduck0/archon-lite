import { start } from './index.js';
import { githubProduct, operator, shared } from '../sessions/index.js';
import { operatorGrants } from '../identity/index.js';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';

async function deployed() {
  if (existsSync('c2-restoring')) throw Error('Incomplete restore');
  const config = operator(process.env);
  const grant = operatorGrants(config.identity);
  async function listen(app) {
    async function apply([action, id, value]) {
      if (action === 'review') return app.observe(id, value);
      if (!['deny', 'restore'].includes(action)) throw Error();
      grant(value, id, action === 'restore');
    }
    const server = createServer({ allowHalfOpen: true }, socket => {
      let input = '';
      socket.setTimeout(5000, () => socket.destroy());
      socket.on('error', () => {});
      socket.setEncoding('utf8').on('data', data => {
        input += data;
        if (input.length > 8192) socket.destroy();
      }).on('end', async () => {
        try { await apply(JSON.parse(input)); socket.end('ok'); }
        catch { socket.end('refused'); }
      });
    });
    server.listen('c2-control.sock');
    await once(server, 'listening');
    return server;
  }
  return start(config, { token: readFileSync('c2-key'),
    tls: { key: readFileSync('c2-tls.key'), cert: readFileSync('c2-tls.crt') } }, listen);
}

try {
  const lan = process.argv[2] === '--operator';
  const standin = process.env.C2_OAUTH === 'standin';
  const close = lan ? await deployed() : await start(standin ? shared() : githubProduct());
  console.log(lan ? 'Sessions: https://192.168.1.55:4201' : 'Sessions: http://127.0.0.1:4201');
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch {
  console.error(process.argv[2] !== '--operator' && process.env.C2_OAUTH !== 'standin'
    ? 'Cannot start Sessions. Check PostgreSQL on 127.0.0.1:4202, C2_FINGERPRINT_KEY and that no other worker owns the database.'
    : 'Cannot start Sessions. Check C2_IDS, C2_OAUTH and C2_SDK stand-ins, C2_FINGERPRINT_KEY, C2_LITERALS, port 4201, PostgreSQL access and other workers.');
  process.exitCode = 1;
}
