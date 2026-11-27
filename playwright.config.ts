import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/extension.spec.ts',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  outputDir: process.env.GHOSTCHAT_TEST_RESULTS_DIR ?? '.output/test-results',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' }
})
