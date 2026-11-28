import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { openRequestInspectorFixture } from "../../scripts/visual-capture/request-inspector-fixture";
import { openProjectChat } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("Project Chat exposes a real memory failure, changes the model, and retries without sending the draft", async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), "cake-chat-memory-blocker-"));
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
    const summaryModels: string[] = [];
    let chatRequests = 0;
    closeProvider = await openRequestInspectorFixture(
      { cakeHome, project },
      {
        utilityModelId: "offline-summarizer",
        script(body) {
          if (/Compaction: (?:compress message|merge lines)/.test(body)) {
            const selected = JSON.parse(body).model;
            summaryModels.push(selected);
            return selected === "offline-summarizer"
              ? []
              : [{ role: "assistant", content: "Original decision retained." }];
          }
          chatRequests++;
          return [{ role: "assistant", content: "Project chat answered." }];
        },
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
    await composer.fill("Keep the original project decision. " + "Extra detail. ".repeat(45));
    await send.click();
    await expect(page.getByText("Project chat answered.", { exact: true })).toBeVisible();
    const warning = page.getByText("Chat paused: memory summarization failed", { exact: true });
    await expect(warning).toBeVisible();
    await expect(page.getByText(/inspection-fixture\/offline-summarizer ·/)).toBeVisible();
    await composer.fill("Keep this next question in the draft");
    await expect(send).toBeDisabled();
    await page.screenshot({ path: info.outputPath("memory-blocked.png") });
    await page.getByRole("button", { name: "Model settings" }).click();
    const selector = page.getByRole("combobox", { name: "Summarization model" });
    await expect(selector).toBeVisible();
    await page.screenshot({ path: info.outputPath("memory-model-settings.png") });
    await selector.selectOption("inherit");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeEnabled();
    await page.keyboard.press("Escape");
    await retry.click();
    await expect(warning).toHaveCount(0);
    expect(summaryModels).toEqual(["offline-summarizer", "inspection-fixture"]);
    expect(chatRequests).toBe(1);
    await expect(composer).toHaveValue("Keep this next question in the draft");
    await expect(send).toBeEnabled();
  } finally {
    await app?.close();
    await closeProvider?.();
    await rm(root, { recursive: true, force: true });
  }
});
