import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { fixtureDefaultPreset } from "./fixtures/fixture-model";
import { openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

// The rest of the preset settings is in tests/full-app/model-presets.test.ts. Only a browser
// starts a drag from a real pointer and finds the row under it.
test("a preset moves to where its handle is dropped", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-model-preset-drag-"));
  const cakeHome = join(root, "cake");
  const [preset] = fixtureDefaultPreset().modelPresets;
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 7,
      data: {
        ...defaultApplicationState(),
        modelPresets: [
          { ...preset, name: "First" },
          { ...preset, id: "00000000-0000-4000-8000-0000000000f2", name: "Second" },
        ],
      },
    }),
  );
  const application = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_HOME: cakeHome,
      CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    await openSettings(page);
    const presets = page.getByLabel("Model Presets");
    const names = presets.locator("article strong");
    await expect(names).toHaveText(["First", "Second"]);
    await presets
      .getByRole("button", { name: "Drag to reorder Second" })
      .dragTo(presets.getByRole("article").first());
    await expect(names).toHaveText(["Second", "First"]);
  } finally {
    await application.close();
    await rm(root, { recursive: true, force: true });
  }
});
