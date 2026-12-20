import { join, resolve } from "node:path";
import { test, expect } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import {
  streamingMetrics,
  validateStreamingSample,
  type Run,
} from "../../scripts/performance/regression";
import { measureStreaming } from "./fixtures/streaming-performance";

test("Project Chat streams through dense history without reparsing associations or repainting unchanged text rows", async ({}, info) => {
  const home = info.outputPath("home");
  const application = await electron.launch({
    args: [resolve(".")],
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: join(home, "user-data"),
      CAKE_HOME: home,
      PI_CODING_AGENT_DIR: join(home, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    await application.firstWindow();
    const metrics = {} as Run["metrics"];
    await measureStreaming(application, info.outputDir, 3, metrics);
    await info.attach("streaming samples", {
      body: JSON.stringify(metrics),
      contentType: "application/json",
    });
    for (const name of streamingMetrics) {
      expect(metrics[name]).toHaveLength(3);
      for (const sample of metrics[name]) validateStreamingSample(name, sample);
    }
  } finally {
    await application.close();
  }
});
