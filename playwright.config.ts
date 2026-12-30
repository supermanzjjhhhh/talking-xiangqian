import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const DEFAULT_LOCAL_URL = "http://127.0.0.1:4173";
const liveBaseUrl = process.env.PLAYWRIGHT_BASE_URL?.trim();
const baseURL = liveBaseUrl || DEFAULT_LOCAL_URL;
const isCI = Boolean(process.env.CI);
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
const hasBuiltWorker = existsSync(".cloudflare/output/v1/workers/default/bundle/index.js");

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 2 : undefined,
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report", open: "never" }],
  ],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: liveBaseUrl
    ? undefined
    : {
        command: hasBuiltWorker ? "npm run serve:e2e" : "npm run build && npm run serve:e2e",
        url: `${DEFAULT_LOCAL_URL}/api/health`,
        reuseExistingServer: !isCI,
        timeout: 60_000,
      },
});
