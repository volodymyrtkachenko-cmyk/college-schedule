import { defineConfig, devices } from "@playwright/test";

/**
 * E2E-сьют розкладу ДФКР.
 *
 * - Бекенд: справжній FastAPI на SQLite з детермінованими демо-даними (e2e/backend/seed.py).
 * - Фронтенд: production-збірка Next.js (`next build && next start`).
 * - Збої мережі, повільний «холодний старт» і Google Classroom мокаються через page.route.
 *
 * Запуск: `npx playwright test` (див. e2e/README.md).
 */
const API_PORT = Number(process.env.E2E_API_PORT || 8010);
const WEB_PORT = Number(process.env.E2E_WEB_PORT || 3100);
const BASE_URL = `http://127.0.0.1:${WEB_PORT}`;

const shared = {
  baseURL: BASE_URL,
  locale: "uk-UA",
  timezoneId: "Europe/Kyiv",
  colorScheme: "dark" as const,
  // Service worker PWA перехоплював би запити й обходив page.route.
  serviceWorkers: "block" as const,
  trace: "retain-on-failure" as const,
  screenshot: "only-on-failure" as const,
};

// Функціональні сценарії ганяємо на десктопі й смартфоні; візуальні — на всіх ширинах.
const FUNCTIONAL = /e2e\/specs\/(schedule|homework|resilience|a11y)\.spec\.ts/;
const VISUAL = /e2e\/specs\/(layout|visual)\.spec\.ts/;

export default defineConfig({
  testDir: "./e2e/specs",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: Number(process.env.E2E_RETRIES ?? (process.env.CI ? 1 : 0)),
  workers: process.env.CI ? 3 : undefined,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }], ["json", { outputFile: "test-results/results.json" }]]
    : [["list"], ["html", { open: "never" }]],
  use: shared,
  projects: [
    {
      name: "desktop-1440",
      testMatch: [FUNCTIONAL, VISUAL],
      use: { ...devices["Desktop Chrome"], ...shared, viewport: { width: 1440, height: 900 } },
    },
    {
      name: "laptop-1024",
      testMatch: VISUAL,
      use: { ...devices["Desktop Chrome"], ...shared, viewport: { width: 1024, height: 768 } },
    },
    {
      name: "tablet-768",
      testMatch: VISUAL,
      use: { ...devices["Desktop Chrome"], ...shared, viewport: { width: 768, height: 1024 }, hasTouch: true },
    },
    {
      name: "mobile-500",
      testMatch: VISUAL,
      use: { ...devices["Desktop Chrome"], ...shared, viewport: { width: 500, height: 900 }, hasTouch: true },
    },
    {
      name: "mobile-390",
      testMatch: [FUNCTIONAL, VISUAL],
      use: {
        ...devices["Pixel 7"],
        ...shared,
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: "bash e2e/backend/start.sh",
      url: `http://127.0.0.1:${API_PORT}/api/groups`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: "bash e2e/start-frontend.sh",
      url: BASE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 420_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
