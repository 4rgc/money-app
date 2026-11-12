const {defineConfig} = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'tests/browser',
  reporter: 'list',
  fullyParallel: true,
  workers: 2,
  use: {
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
});
