import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { defineConfig } from "@playwright/test";

const systemChromium = fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined;
const pwTmp = path.join(os.tmpdir(), "oa-playwright-xdg");

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 45_000,
  retries: 0,
  use: {
    headless: true,
    launchOptions: {
      ...(systemChromium ? { executablePath: systemChromium } : {}),
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-gpu",
        "--disable-crash-reporter",
        "--disable-dev-shm-usage"
      ],
      env: {
        ...process.env,
        XDG_CONFIG_HOME: path.join(pwTmp, "config"),
        XDG_CACHE_HOME: path.join(pwTmp, "cache")
      }
    }
  }
});
