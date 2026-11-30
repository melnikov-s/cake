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
    const releaseRetry = Promise.withResolvers<void>();
    closeProvider = await openRequestInspectorFixture(
      { cakeHome, project },
      {
        utilityModelId: "offline-summarizer",
        // Hold the retried summary so the busy Retry state can be observed.
        async beforeResponse(body) {
          if (
            /Compaction: (?:compress message|merge lines)/.test(body) &&
            JSON.parse(body).model === "inspection-fixture"
          )
            await releaseRetry.promise;
        },
        script(body) {
          if (/Compaction: (?:compress message|merge lines)/.test(body)) {
            const selected = JSON.parse(body).model;
            summaryModels.push(selected);
            return selected === "offline-summarizer"
              ? []
              : [{ role: "assistant", content: "Original decision retained." }];
          }
          chatRequests++;
          // Enough answer to fill the transcript behind the paused banner.
          const detail = Array.from(
            { length: 12 },
            (_, index) => `Supporting detail ${index + 1}.`,
          );
          return [
            { role: "assistant", content: ["Project chat answered.", ...detail].join("\n\n") },
          ];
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
    const banner = page.getByLabel("Chat paused: memory summarization failed");
    const modelName = banner.getByText("offline-summarizer", { exact: true });
    await expect(modelName).toBeVisible();
    await expect(modelName).toHaveAttribute("title", "inspection-fixture/offline-summarizer");
    await composer.fill("Keep this next question in the draft");
    await expect(send).toBeDisabled();
    // The banner docks above the composer and the transcript reserves its height, so the
    // newest message ends above it instead of showing through it.
    const layouts: Record<string, unknown>[] = [];
    for (const width of [1280, 560]) {
      // Narrow windows show the Workspace instead of the chat; close it to keep the chat.
      if (width < 800) await page.getByRole("button", { name: "Close Workspace" }).click();
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: info.outputPath(`memory-blocked-${width}.png`) });
      layouts.push(
        await banner.evaluate((element, width) => {
          const chat = element.closest<HTMLElement>('[data-slot="chat"]')!;
          const bannerTop = element.getBoundingClientRect().top;
          const messages = chat.querySelectorAll('[data-slot="message"]');
          const lastMessage = messages[messages.length - 1]!.getBoundingClientRect();
          const canvas = document.createElement("canvas").getContext("2d")!;
          canvas.fillStyle = getComputedStyle(element).backgroundColor;
          canvas.fillRect(0, 0, 1, 1);
          return {
            width,
            reservesBanner:
              parseFloat(chat.style.getPropertyValue("--composer-dock-height")) >=
              chat.getBoundingClientRect().bottom - bannerTop - 1,
            transcriptEndsAbove: lastMessage.bottom <= bannerTop + 1,
            opaque: canvas.getImageData(0, 0, 1, 1).data[3] === 255,
          };
        }, width),
      );
    }
    expect(layouts).toEqual(
      [1280, 560].map((width) => ({
        width,
        reservesBanner: true,
        transcriptEndsAbove: true,
        opaque: true,
      })),
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Model settings" }).click();
    const selector = page.getByRole("combobox", { name: "Summarization model" });
    await expect(selector).toBeVisible();
    await page.screenshot({ path: info.outputPath("memory-model-settings.png") });
    await selector.selectOption("inherit");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeEnabled();
    await page.keyboard.press("Escape");
    await retry.click();
    const retrying = banner.getByRole("button", { name: /^Retrying…/ });
    await expect(retrying).toBeDisabled();
    await expect(retrying).toHaveText(/^Retrying…\d+s$/);
    expect(await retrying.evaluate((element) => Number(getComputedStyle(element).opacity))).toBe(1);
    await banner.screenshot({ path: info.outputPath("memory-retrying.png") });
    releaseRetry.resolve();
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
