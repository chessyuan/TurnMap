import { defineConfig } from 'vitest/config';

const domTests = ['tests/{dom,ui-rail,ui-panel}/**/*.test.ts', 'tests/unit/ui/**/*.test.ts'];

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['tests/**/*.test.ts'],
          exclude: ['**/e2e/**', ...domTests],
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'happy-dom',
          include: domTests,
          exclude: ['**/e2e/**'],
        },
      },
    ],
  },
});
