import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));
const names = ['core', 'security', 'storage', 'extraction', 'browser', 'search', 'workflow', 'agent', 'server', 'testing', 'computer'];

// Tests run against the TypeScript sources (no build required).
const alias = [...names.map((n) => ({ find: `@dream_engine/${n}`, replacement: pkg(n) })), { find: /^bashirweb$/, replacement: pkg('bashirweb') }];

export default defineConfig({
  resolve: { alias },
  test: {
    setupFiles: ['./tests/setup.ts'],
    // Browser tests are CPU heavy; cap worker processes (pool options are global in Vitest 3).
    poolOptions: { forks: { maxForks: 2, minForks: 1 } },
    projects: [
      { resolve: { alias }, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'], environment: 'node', setupFiles: ['./tests/setup.ts'] } },
      {
        resolve: { alias },
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['./tests/setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // Browser tests are CPU heavy; keep parallelism modest.
          maxConcurrency: 2,
          pool: 'forks',
        },
      },
      {
        // Packaged-install tests: deploy the production bundle and use it like a consumer (needs `pnpm build`).
        resolve: { alias },
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['./tests/setup.ts'],
          testTimeout: 180_000,
          hookTimeout: 300_000,
          pool: 'forks',
        },
      },
    ],
  },
});
