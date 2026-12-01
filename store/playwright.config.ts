import { defineConfig } from "@playwright/test";

// Store images only (`npm run store-assets`); the e2e suite lives in ../playwright.config.ts.
export default defineConfig({
  testDir: ".",
  testMatch: "assets.spec.ts",
  timeout: 180_000,
  workers: 1,
  reporter: "list",
});
