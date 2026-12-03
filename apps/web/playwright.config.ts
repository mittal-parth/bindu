import { defineConfig } from "@playwright/test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const storage = mkdtempSync(join(tmpdir(), "bindu-e2e-"));
const chromium = process.env.BINDU_CHROMIUM_PATH ?? (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
const env = {
  BINDU_AUTH_MODE: "fixture",
  BINDU_MODEL_PROVIDER: "fixture",
  BINDU_BROWSER_PROVIDER: "local",
  BINDU_TOOL_PROVIDER: "fixture",
  BINDU_PUBLIC_ORIGIN: "http://127.0.0.1:3010",
};
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3010",
    browserName: "chromium",
    // Keep software rendering out of unrelated checks. Motion tests opt in where needed.
    reducedMotion: "reduce",
    launchOptions: { executablePath: chromium },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "pnpm --filter @bindu/api start",
      cwd: "../..",
      url: "http://127.0.0.1:3001/health",
      timeout: 60_000,
      reuseExistingServer: false,
      env: { ...env, BINDU_API_PORT: "3001", BINDU_FIXTURE_STEP_MS: "1000", RIVETKIT_STORAGE_PATH: join(storage, "rivet"), BINDU_PROVIDER_DATA_DIR: join(storage, "providers"), ...(chromium ? { BINDU_CHROMIUM_PATH: chromium } : {}) },
    },
    {
      command: "node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3010",
      url: "http://127.0.0.1:3010/api/health",
      timeout: 60_000,
      reuseExistingServer: false,
      env,
    },
  ],
});
