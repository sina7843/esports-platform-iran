import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { API_PORT, TMP_DIR, WEB_PORT, WEB_URL, apiEnv } from './env';

const root = join(import.meta.dirname, '..');
// Browser binary downloads can be blocked; use the installed Chrome, else Edge, else Playwright's own Chromium.
const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome'
  : existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined;

export default defineConfig({
  testDir: '.',
  outputDir: join(TMP_DIR, 'test-results'),
  reporter: [['list'], ['html', { outputFolder: join(TMP_DIR, 'report'), open: 'never' }]],
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // The footer's eNAMAD seal is the only third-party request; every page load would wait for it (10 s each where it is unreachable).
  use: { baseURL: WEB_URL, channel, launchOptions: { args: ['--host-resolver-rules=MAP trustseal.enamad.ir ~NOTFOUND'] }, locale: 'fa-IR', timezoneId: 'Asia/Tehran', trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'pnpm exec tsx src/main.ts',
      cwd: join(root, 'apps/api'),
      env: { ...process.env, ...apiEnv } as Record<string, string>,
      url: `http://127.0.0.1:${API_PORT}/api/v1/health/ready`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
    },
    {
      command: `pnpm exec vite --config ../../e2e/vite.e2e.config.ts --port ${WEB_PORT} --strictPort --host 127.0.0.1`,
      cwd: join(root, 'apps/web'),
      env: { ...process.env, NODE_ENV: 'development' } as Record<string, string>,
      stdout: 'pipe',
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
