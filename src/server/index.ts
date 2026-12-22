import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { handleWebRequest } from '../web/server.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const key = readFileSync(required('TLS_KEY_FILE'));
const cert = readFileSync(required('TLS_CERT_FILE'));
const port = Number(process.env.PORT ?? '8443');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535');
const server = createServer({ key, cert, minVersion: 'TLSv1.2' }, handleWebRequest);
server.listen(port, '0.0.0.0', () => console.log('Archon-Lite HTTPS listening'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
