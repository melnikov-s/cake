import { expect } from "@playwright/test";
import { asked, replied, seedPermanentChat, toolCalled } from "../../tests/helpers/permanentChat";
import type { VisualCaptureScenario } from "./scenarios";

const states = ["default"] as const;

/** The same chat in the browser app, which alone has the phone layout. */
export const browserOpenedTodosScenario = {
  name: "browser-opened-todos",
  description: "To-dos the user opened from the chat, at phone size",
  states,
} as const;

const opened = (
  _tag: "AttentionItem" | "RecommendedTodo",
  index: number,
  title: string,
  timestamp: number,
) => {
  const todoId = `00000000-0000-4000-8000-00000000005${index}`;
  return {
    ...asked("The user opened this to-do.", timestamp, { todoId }),
    origin: { _tag, todoId, title, reason: "It waits for your decision" },
  };
};
const longTitle =
  "Recover the unsent message after a cold start on phones when the connection to the Mac drops during sign-in, and keep its attachments";

export function createOpenedTodosScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "opened-todos",
    description:
      "To-dos the user opened from Needs attention and Recommended next, with short and long titles",
    states,
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      await seedPermanentChat(
        paths.cakeHome,
        [
          asked("What should I look at first?", 1),
          replied("Two to-dos wait for you.", 2),
          opened("AttentionItem", 1, "Slow startup", 3),
          ...toolCalled("read-1", "read", { path: "startup.md" }, "The font blocks startup.", 4),
          replied("Startup waits for the font. Loading it later saves two seconds.", 5),
          opened("RecommendedTodo", 2, longTitle, 6),
          ...toolCalled("read-2", "read", { path: "drafts.md" }, "Drafts are saved.", 7),
          replied("The draft is saved, but its attachments are not.", 8),
          opened("AttentionItem", 3, longTitle, 9),
          replied("Should attachments stay for a day or until they are sent?", 10),
          opened("RecommendedTodo", 4, "Merge the settings pages", 11),
          replied("Both pages show the same six settings.", 12),
        ],
        { home: paths.home },
      );
      return close;
    },
    async prepare(page) {
      await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible({
        timeout: 20_000,
      });
      const rows = page.locator('.transcript [data-slot="task-discussion"]');
      await expect(rows.last()).toContainText("Merge the settings pages", { timeout: 20_000 });
      await expect(rows).toHaveCount(4);
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator("body"),
  };
}
