import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation.ts";
import type { VisualCaptureScenario } from "./scenarios";

const states = ["default", "attention", "asks-to-close", "asks-to-close-attention"] as const;

/** The same chat in the browser app, which alone has the phone layout. */
export const browserTodoRecommendationScenario = {
  name: "browser-todo-recommendation",
  description: "The recommended to-do above the message box, at phone size",
  states,
} as const;

const todo = (index: number, title: string, fields: object = {}) => ({
  id: `00000000-0000-4000-8000-0000000000${index}`,
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  createdAt: `2026-11-0${index % 10}T12:00:00.000Z`,
  ...fields,
});
const search = todo(11, "Search misses files in new worktrees");

const decision = "Remote access design";

export function createTodoRecommendationScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  return {
    name: "todo-recommendation",
    description: "The recommended to-do alone, below Needs attention, and after two skips",
    states,
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      const file = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(file, "utf8"));
      const [project] = application.data.projects;
      project.todos = {
        selectedId: null,
        sequence: 0,
        deliveryToken: null,
        pending: [],
        items: [
          search,
          todo(12, "Slow startup on large projects"),
          todo(13, "Merge the two settings pages"),
          todo(14, decision, {
            needsAttention: true,
            attentionReason: "Choose who can sign in",
          }),
        ],
      };
      project.todoRecommendations = {
        ranked: [
          {
            id: search.id,
            reason: "You called it urgent yesterday, and its fix has landed.",
            nextStep: "Search for a file you just added in a new worktree.",
          },
        ],
        later: [],
        skips: {},
      };
      await writeFile(file, JSON.stringify(application));
      return close;
    },
    async prepare(page, state) {
      await openProjectChat(page);
      const pill = page.getByRole("group", { name: /^(Recommendation$|Close this to-do\?)/ });
      await expect(pill).toContainText(search.title);
      const attention = page.getByRole("button", { name: `Open attention: ${decision}` });
      await expect(attention).toBeVisible();
      if (!state.endsWith("attention")) {
        await page.getByRole("button", { name: `Clear attention: ${decision}` }).click();
        await expect(attention).toHaveCount(0);
      }
      if (state.startsWith("asks-to-close")) {
        const keep = pill.getByRole("button", { name: "Keep" });
        // Every to-do once, then the first one again.
        await expect(async () => {
          if (!(await keep.isVisible()))
            await pill.getByRole("button", { name: "Skip for now" }).click({ timeout: 1_000 });
          await expect(keep).toBeVisible({ timeout: 300 });
        }).toPass({ timeout: 20_000 });
        await expect(pill).toContainText(search.title);
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator("body"),
  };
}

async function openProjectChat(page: Page) {
  const rail = await browserRail(page);
  await rail
    .getByRole("button", { name: /^Open Project Chat for / })
    .first()
    .click();
  await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible({
    timeout: 20_000,
  });
}
