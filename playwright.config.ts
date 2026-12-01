import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60000,
  expect: { timeout: 15000 },
  use: {
    baseURL: 'http://127.0.0.1:5231',
    headless: true,
    launchOptions: {
      executablePath:
        process.env.PW_CHROME ??
        'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe',
      args: ['--use-angle=d3d11'],
    },
  },
  webServer: {
    command: 'npx vite --port 5231 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:5231',
    reuseExistingServer: true,
    timeout: 30000,
  },
});
