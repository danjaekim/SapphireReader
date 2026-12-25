import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// Cloud workspaces come with Chromium already here; elsewhere Playwright uses its own download.
const local = "/opt/pw-browsers/chromium";

export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    // The service worker would answer some requests itself, which hides them from the tests.
    serviceWorkers: "block",
    launchOptions: {
      args: ["--no-proxy-server"],
      ...(!process.env.CI && existsSync(local) ? { executablePath: local } : {}),
    },
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  ],
});
