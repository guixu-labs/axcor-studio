import { defineConfig } from '@playwright/test';

// Pair run-config with the real services to balance the two macOS jobs.
const serviceSpecs = '**/{real-*,run-config}.spec.ts';

export default defineConfig({
  testDir: './tests/e2e',
  projects: [
    { name: 'services', testMatch: serviceSpecs },
    { name: 'desktop', testIgnore: serviceSpecs },
  ],
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'list',
  use: { headless: !process.env.CI, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
