import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/extension.spec.ts',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  outputDir: '.output/test-results'
})
