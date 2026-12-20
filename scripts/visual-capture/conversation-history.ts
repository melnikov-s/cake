import { expect } from "@playwright/test";
import {
  leaveRail,
  openProjectChat,
  openSession,
} from "../../tests/electron/fixtures/workspace-navigation";
import type { VisualCaptureScenario } from "./scenarios";
import { createSessionHeaderTitleScenario } from "./session-header-title";

export function createConversationHistoryScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  const title = "V2 Architecture";
  return {
    name: "conversation-history",
    description: "Switch between Cake Chat and a recent session without losing the draft",
    states: ["default", "back", "expanded", "cake-chat", "cake-chat-expanded"],
    seed: createSessionHeaderTitleScenario(base, title).seed,
    async prepare(page, state) {
      await openProjectChat(page, "visual-capture-project");
      await openSession(page, title);
      const rail = page.locator('[data-slot="project-rail"]');
      const recents = rail.getByRole("region", { name: "Recents" });
      const session = recents.getByRole("button", {
        name: `Open ${title} in visual-capture-project`,
      });
      const cake = rail.getByRole("button", { name: "Open Cake Chat" });
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.fill("Retained thread draft");
      await expect(page.getByRole("group", { name: "Conversation history" })).toHaveCount(0);
      await expect(session.getByText("VA", { exact: true })).toBeVisible();
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+BracketLeft" : "Alt+ArrowLeft",
      );
      await expect(
        page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
      ).toBeVisible();
      if (state === "back") return;
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+BracketRight" : "Alt+ArrowRight",
      );
      await expect(composer).toHaveValue("Retained thread draft");
      await cake.click();
      await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
      await expect(rail.getByRole("button").first()).toHaveAccessibleName("Open Cake Chat");
      await expect(cake).toHaveAttribute("aria-current", "page");
      await expect(recents.getByRole("button").first()).toHaveAccessibleName(
        `Open ${title} in visual-capture-project`,
      );
      const expand = async (button: typeof cake) => {
        await button.hover();
        await expect.poll(async () => (await rail.boundingBox())?.width).toBe(240);
      };
      if (state === "cake-chat-expanded") return expand(cake);
      const collapse = async () => {
        await leaveRail(page);
        await expect.poll(async () => (await rail.boundingBox())?.width).toBe(54);
      };
      await collapse();
      if (state === "cake-chat") return;
      // Click inside the original icon column, without waiting for hover disclosure.
      const bounds = (await session.boundingBox())!;
      await page.mouse.click(bounds.x + 22, bounds.y + bounds.height / 2);
      await expect(composer).toHaveValue("Retained thread draft");
      await expect(recents.getByRole("button").first()).toHaveAttribute("aria-current", "page");
      if (state === "expanded") await expand(session);
      else await collapse();
    },
    region: (page) => page.locator("body"),
  };
}
