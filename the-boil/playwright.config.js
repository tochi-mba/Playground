import { defineConfig } from '@playwright/test';

const isCi = Boolean(process.env.CI);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: isCi ? 1 : 0,
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:3107',
    viewport: { width: 1280, height: 720 },
    channel: !isCi && process.platform === 'win32' ? 'chrome' : undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: isCi
        ? [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-webgl',
            '--ignore-gpu-blocklist',
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
          ]
        : [
            '--enable-webgl',
            '--ignore-gpu-blocklist',
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
          ],
    },
  },
  globalSetup: './tests/e2e/global-setup.js',
});
