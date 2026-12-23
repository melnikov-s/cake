import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

test("the title bar names every conversation without covering controls, input or navigation", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-conversation-identity-"));
  const paths = {
    cakeHome: join(temporary, "cake-home"),
    project: join(temporary, "project"),
    userData: join(temporary, "user-data"),
  };
  const scenario = findVisualCaptureScenario("conversation-identity")!;
  const cleanup = await scenario.seed(paths, "dark");
  const repositoryRoot = resolve(import.meta.dirname, "../..");
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: paths.userData,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    for (const [state, width] of [
      ["project-chat", 1440],
      ["long-title", 1280],
      ["long-title", 760],
      ["short-title", 1280],
      ["browser", 960],
      ["global-chat", 960],
    ] as const) {
      await application.evaluate(
        ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 784),
        width,
      );
      await scenario.prepare(page, state, application);
      await page.screenshot({ path: test.info().outputPath(`${state}-${width}.png`) });
    }
  } finally {
    await application.close().catch(() => undefined);
    if (typeof cleanup === "function") await cleanup();
    await rm(temporary, { recursive: true, force: true });
  }
});
