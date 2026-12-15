import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', 'dist/**', 'tests/spikes/**'],
    projects: [
      {
        test: {
          name: 'arch',
          include: ['tests/arch/**/*.test.ts'],
          exclude: ['**/node_modules/**', 'tests/spikes/**'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          exclude: ['**/node_modules/**', 'tests/spikes/**'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          exclude: ['**/node_modules/**', 'tests/spikes/**'],
          environment: 'node',
          globalSetup: ['./tests/integration/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
