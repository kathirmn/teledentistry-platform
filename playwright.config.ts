import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.E2E_PORT || '3100';
const BASE = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: BASE,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } }],
  // Requires `npm run build` first (CI builds before running the suite).
  webServer: {
    command: 'node server.js',
    url: `${BASE}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NODE_ENV: 'production',
      DATABASE_URL: '',
      DATABASE_URL_UNPOOLED: '',
      PORT,
      APP_URL: BASE,
      ALLOWED_ORIGINS: BASE,
      ROOM_TOKEN_SECRET: 'e2e-only-secret-0123456789abcdef0123456789abcdef',
      INSTITUTION_VINAYAKA_ADMIN_EMAIL: 'admin@vinayakamissions.edu',
      INSTITUTION_VINAYAKA_ADMIN_PASSWORD: 'VinayakaAdmin2026!',
      SUPERADMIN_EMAIL: 'superadmin@teledentistry.local',
      SUPERADMIN_PASSWORD: 'SuperAdmin2026!',
      LOG_LEVEL: 'warn',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
