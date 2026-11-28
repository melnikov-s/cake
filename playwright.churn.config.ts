import { defineConfig } from "@playwright/test";
import performance from "./playwright.performance.config";

// Inherit the serial, hidden Electron queue setup, not the regression suite's trace recording.
export default defineConfig(performance, {
  testMatch: "session-churn.performance.spec.ts",
  use: { trace: "off" },
});
