import { homedir } from 'node:os';
import { join } from 'node:path';
import { start } from './index.js';

try {
  const close = await start(join(homedir(), '.archon-lite.sqlite'));
  console.log('Sessions: http://127.0.0.1:4201');
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
} catch {
  console.error('Cannot start Sessions. Check port 4201 and home directory access.');
  process.exitCode = 1;
}
