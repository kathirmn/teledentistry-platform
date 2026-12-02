import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    include: ['test/**/*.test.{ts,tsx,js,mjs}'],
    environment: 'jsdom',
    environmentMatchGlobs: [['test/server/**', 'node']],
    setupFiles: ['test/setup.ts'],
    testTimeout: 15000,
    restoreMocks: true,
  },
});
