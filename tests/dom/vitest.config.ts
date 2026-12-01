import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/dom/**/*.test.ts'],
    environment: 'happy-dom',
    environmentOptions: { happyDOM: { url: 'https://chatgpt.com/c/example' } },
    testTimeout: 15_000,
  },
});
