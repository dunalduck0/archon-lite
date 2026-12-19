import { spawnSync } from 'node:child_process';

const SUITES: Record<string, readonly string[]> = {
  admission: ['vitest', 'run', '--project', 'integration', 'tests/integration/identity/admission.test.ts'],
  independence: ['vitest', 'run', '--project', 'unit', 'tests/unit/independence.test.ts'],
  redaction: ['vitest', 'run', '--project', 'unit', 'tests/unit/redaction-gate.test.ts'],
};

const suiteName = process.argv[2];

function runVitest(args: readonly string[]): number {
  const result = spawnSync('npx', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  return result.status ?? 1;
}

if (!suiteName) {
  for (const name of ['independence', 'redaction', 'admission'] as const) {
    const code = runVitest(SUITES[name]!);
    if (code !== 0) {
      process.exit(code);
    }
  }
  process.exit(0);
}

const commandArgs = SUITES[suiteName];
if (!commandArgs) {
  console.error(
    `Unknown suite "${suiteName}". Available suites: ${Object.keys(SUITES).join(', ')}`,
  );
  process.exit(2);
}

process.exit(runVitest(commandArgs));
