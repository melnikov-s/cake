import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Page } from "@playwright/test";
import { openRequestInspectorFixture } from "../../scripts/visual-capture/request-inspector-fixture";
import { openProjectChat } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

for (const scope of ["global", "project-chat"] as const) {
  test(`${scope} resets context with topics, retains its transcript and reopens its Context inspector`, async ({}, info) => {
    const root = await mkdtemp(join(tmpdir(), "cake-context-outline-"));
    const cakeHome = join(root, "cake-home");
    const project = join(root, "project");
    const userData = join(root, "user-data");
    await Promise.all([
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(join(cakeHome, "pi"), { recursive: true }),
      mkdir(project),
      mkdir(userData),
    ]);
    const requests: string[] = [];
    const prompt = "Keep the interface quiet.";
    const closeProvider = await openRequestInspectorFixture(
      { cakeHome, project },
      {
        script(body) {
          requests.push(body);
          const input = JSON.parse(body).messages.findLast(
            ({ role }: { role: string }) => role === "user",
          );
          const turnId = /<cake-turn id=\\?"([^"\\]+)\\?"/.exec(
            JSON.stringify(input?.content),
          )?.[1];
          if (!turnId) return undefined;
          return [
            {
              role: "assistant",
              content: `<cake-todo>${JSON.stringify({ turnId, todoId: null, newTopic: true, topicTitle: "Interface preferences" })}</cake-todo>Use familiar disclosure triangles.`,
            },
          ];
        },
      },
    );
    const launch = () =>
      electron.launch({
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
    const openChat = async (page: Page) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      if (scope === "global")
        await page.getByRole("button", { name: "Cake Chat", exact: true }).click();
      else await openProjectChat(page, "visual-capture-project");
      return page.getByRole("combobox", {
        name: scope === "global" ? "Message Cake Chat" : "Message Project Chat",
        exact: true,
      });
    };
    let app = await launch();
    try {
      const page = await app.firstWindow();
      const input = await openChat(page);
      await input.fill(prompt);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(
        page.getByText("Use familiar disclosure triangles.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await input.fill("Unsent draft stays here");
      await page.getByRole("button", { name: "Browse context", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Context", exact: true });
      await expect(dialog.getByRole("button", { name: /Interface preferences/ })).toBeVisible();
      await dialog.getByRole("button", { name: /Interface preferences/ }).click();
      await expect(dialog).toContainText(prompt);
      await expect(dialog).toContainText("Use familiar disclosure triangles.");
      await expect(
        dialog.getByRole("heading", {
          name: scope === "global" ? "Cake Chat" : "Project Chat",
          exact: true,
        }),
      ).toBeVisible();
      await info.attach(`${scope}-topic-browser`, {
        body: await page.screenshot({
          path: info.outputPath(`${scope}-topic-browser.png`),
          scale: "css",
        }),
        contentType: "image/png",
      });
      await dialog.getByRole("button", { name: "Model context", exact: true }).click();
      await dialog.getByRole("button", { name: "Reset context", exact: true }).click();
      await expect(dialog.getByText("Context reset.", { exact: true })).toBeVisible();
      await expect(
        dialog.getByRole("row", { name: "Update reason Manual", exact: true }),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Topic recall", exact: true }).click();
      await expect(dialog).toContainText("Interface preferences");
      await info.attach(`${scope}-topic-context`, {
        body: await page.screenshot({ path: info.outputPath(`${scope}-topic-context.png`) }),
        contentType: "image/png",
      });
      expect(requests).toHaveLength(1);
      await dialog.getByRole("button", { name: "Close context", exact: true }).click();
      await expect(input).toHaveValue("Unsent draft stays here");
      await expect(page.getByText(prompt, { exact: true })).toBeVisible();
      await app.close();
      app = await launch();
      const reopened = await app.firstWindow();
      await openChat(reopened);
      await expect(reopened.getByText(prompt, { exact: true })).toBeVisible();
      await reopened.getByRole("button", { name: "Browse context", exact: true }).click();
      const restored = reopened.getByRole("dialog", { name: "Context", exact: true });
      await expect(restored.getByRole("button", { name: /Interface preferences/ })).toBeVisible();
      await restored.getByRole("button", { name: "Model context", exact: true }).click();
      await expect(
        restored.getByRole("row", { name: "Update reason Manual", exact: true }),
      ).toBeVisible();
      await restored.getByRole("button", { name: "Topic recall", exact: true }).click();
      await expect(restored).toContainText("Interface preferences");
      expect(requests).toHaveLength(1);
    } finally {
      await app.close();
      await closeProvider();
      await rm(root, { recursive: true, force: true });
    }
  });
}
