import { defineConfig } from '@playwright/test';

// Satu worker: setiap instance JetPrint memakai port tetap 8686.
export default defineConfig({
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results',
  projects: [
    { name: 'e2e', testDir: 'tests/e2e', timeout: 60_000 },
    { name: 'soak', testDir: 'tests/soak', timeout: 10 * 60_000 },
  ],
});
