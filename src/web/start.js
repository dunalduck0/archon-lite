import { start } from './index.js';
import { shared } from '../sessions/index.js';

try {
  const close = await start(shared());
  console.log('Sessions: http://127.0.0.1:4201');
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch {
  console.error('Cannot start Sessions. Check C2_IDS, C2_OAUTH and C2_SDK stand-ins, C2_FINGERPRINT_KEY, C2_LITERALS, port 4201, PostgreSQL access and other workers.');
  process.exitCode = 1;
}
