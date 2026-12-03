import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.MOSS_PULSE_E2E_PORT || 4175);
const LIVE_URL = process.env.MOSS_PULSE_LIVE_URL;
// The local cache may not match this Playwright revision, so prefer the system
// Chrome install; set MOSS_PULSE_PW_CHANNEL=bundled to use Playwright's browser.
const requestedChannel = process.env.MOSS_PULSE_PW_CHANNEL ?? "chrome";
const channel = requestedChannel === "bundled" ? undefined : requestedChannel;

export default defineConfig({
  testDir: "./e2e",
  ...(LIVE_URL ? { testMatch: /live\.spec\.ts/ } : { testIgnore: /live\.spec\.ts/ }),
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: LIVE_URL || `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1600, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1600, height: 1000 },
        ...(channel ? { channel } : {}),
      },
    },
  ],
  ...(LIVE_URL
    ? {}
    : {
        webServer: {
          command: "node scripts/e2e-server.mjs",
          url: `http://127.0.0.1:${PORT}/api/health`,
          reuseExistingServer: false,
          timeout: 120_000,
          env: {
            MOSS_PULSE_E2E_PORT: String(PORT),
          },
        },
      }),
});
