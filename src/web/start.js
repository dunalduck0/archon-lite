import { start } from './index.js';

try {
  const close = await start();
  console.log('Sessions: http://127.0.0.1:4201');
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch {
  console.error('Cannot start Sessions. Check port 4201, PostgreSQL access and other workers.');
  process.exitCode = 1;
}
