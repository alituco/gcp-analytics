import { frontendOrigin } from "./e2e/access/ports";
import { defineConfig } from "@playwright/test";

if (process.env.ACCESS_BROWSER_ALLOW_RUN !== "synthetic-local-preview") {
  throw new Error(
    "Access browser tests require explicit synthetic preview opt-in",
  );
}
const runId = process.env.ACCESS_BROWSER_RUN_ID ?? String(Date.now());
if (!/^\d+$/.test(runId))
  throw new Error("Invalid access browser run identifier");
process.env.ACCESS_BROWSER_RUN_ID = runId;

export default defineConfig({
  testDir: "./e2e/access",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/access/setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 15_000 },
  globalTimeout: 10 * 60_000,
  outputDir: `/tmp/gcp-access-browser-results/run-${runId}`,
  reporter: [["list"]],
  use: {
    baseURL: frontendOrigin,
    browserName: "chromium",
    headless: true,
    viewport: { width: 1440, height: 1050 },
    // Test traces can retain invitation bodies; keep only deliberate screenshots.
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
  },
});
