import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { openRequestInspectorFixture } from "../../scripts/visual-capture/request-inspector-fixture";
import { openProjectChat } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("Project Chat follows live work across reload, completion and Stop", async ({}, info) => {
  const release = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let requests = 0;
  const root = await mkdtemp(join(tmpdir(), "cake-chat-activity-"));
  const cakeHome = join(root, "cake-home");
  const project = join(root, "project");
  const userData = join(root, "user-data");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let closeProvider: (() => Promise<void>) | undefined;
  try {
    await Promise.all([
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(join(cakeHome, "pi"), { recursive: true }),
      mkdir(project),
      mkdir(userData),
    ]);

    closeProvider = await openRequestInspectorFixture(
      { cakeHome, project },
      {
        async beforeResponse() {
          requests++;
          await (requests === 1 ? release : second).promise;
        },
        script: () => [{ role: "assistant", content: "Checked the project." }],
      },
    );
    app = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await openProjectChat(page, "visual-capture-project");
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    const send = page.getByRole("button", { name: "Send", exact: true });

    const activity = page.getByLabel("Churning in progress");
    await expect(composer).toBeVisible();
    await expect(activity).toHaveCount(0);
    await composer.fill("Check the project");
    await send.click();
    await expect.poll(() => requests).toBe(1);
    await page.reload();
    await openProjectChat(page, "visual-capture-project");
    await expect(composer).toBeVisible();
    await expect(activity).toBeVisible();
    await page.screenshot({ path: info.outputPath("running.png") });
    release.resolve();
    await expect(page.getByText("Checked the project.", { exact: true })).toBeVisible();
    await expect(activity).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("idle.png") });
    await composer.fill("Check again");
    await send.click();
    await expect.poll(() => requests).toBe(2);
    await expect(activity).toBeVisible();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(activity).toHaveCount(0);
  } finally {
    release.resolve();
    second.resolve();
    await app?.close();
    await closeProvider?.();
    await rm(root, { recursive: true, force: true });
  }
});
