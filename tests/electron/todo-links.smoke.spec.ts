import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");

test("to-do links open open and done items, and wrong Cake links are plain text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-todo-links-"));
  const paths = {
    cakeHome: join(directory, "cake-home"),
    project: join(directory, "project"),
    userData: join(directory, "user-data"),
  };
  const scenario = findVisualCaptureScenario("todo-links")!;
  await scenario.seed(paths, "light");
  const app = await electron.launch({
    args: [repository],
    cwd: repository,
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
    const page = await app.firstWindow();
    await scenario.prepare(page, "default");
    const message = scenario.region(page, "default");
    await expect(message).toContainText("such as the release checklist, is plain text");
    await expect(message.getByRole("link", { name: "the release checklist" })).toHaveCount(0);
    await expect(message.getByText("[blocked]")).toHaveCount(1);
    await expect(message).toContainText("an unsafe link [blocked]");

    const selection = page.locator('[data-slot="selection-bar"]');
    for (const [state, title] of [
      ["open", "Startup investigation"],
      ["done", "Discuss the next milestone"],
    ] as const) {
      await scenario.prepare(page, state);
      await expect(selection).toContainText(title);
      await page.getByRole("button", { name: "All messages", exact: true }).click();
    }
    await scenario.prepare(page, "missing");
    await expect(selection).toHaveCount(0);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
