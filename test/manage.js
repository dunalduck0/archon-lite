import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function manage(action) {
  const arg = Buffer.from(JSON.stringify([action])).toString('base64');
  execFileSync(process.execPath, ['--input-type=module','-', arg],
    { input: readFileSync('test/operator.js'), stdio: ['pipe','ignore','ignore'] });
}
