import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  browserRail,
  phoneLayoutProblems,
} from "../../tests/integration/fixtures/browser-navigation.ts";
import type { VisualCaptureScenario } from "./scenarios";

const states = [
  "default",
  "default-snooze",
  "long-title",
  "attention",
  "attention-snooze",
  "asks-to-close",
] as const;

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
const long = todo(
  12,
  "Recover the unsent message after a cold start on phones when the connection to the Mac drops during sign-in",
);

const waiting = [
  ["Remote access design", "Choose who can sign in"],
  ["Release 1.4", "Test the signed build, then approve it"],
  ["Plan usage chart", "Pick one of the three layouts"],
] as const;

export function createTodoRecommendationScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  return {
    name: "todo-recommendation",
    description:
      "The recommended to-do, only Needs attention while there is some, their Snooze menus, and after two skips",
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
          long,
          todo(13, "Merge the two settings pages"),
          ...waiting.map(([title, attentionReason], index) =>
            todo(14 + index, title, {
              needsAttention: true,
              attentionReason,
              attentionSequence: index + 1,
            }),
          ),
        ],
      };
      project.todoRecommendations = {
        ranked: [
          {
            id: search.id,
            reason: "You called it urgent yesterday, and its fix has landed.",
            nextStep: "Search for a file you just added in a new worktree.",
            revision: search.revision,
          },
          {
            id: long.id,
            reason: "Two people lost a long message this week, and the cause is now known.",
            nextStep: "Close Cake while it signs in, open it again and look for the message.",
            revision: long.revision,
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
      const attention = page.getByRole("group", { name: "Next to-do" });
      await expect(attention).toContainText(waiting[0][0]);
      await expect(pill).toHaveCount(0);
      if (!state.startsWith("attention")) {
        for (const [title] of waiting)
          await attention.getByRole("button", { name: `Clear attention: ${title}` }).click();
        await expect(attention).toHaveCount(0);
        await expect(pill).toContainText(search.title);
      }
      if (state === "long-title") {
        await pill.getByRole("button", { name: "Skip for now" }).click();
        await expect(pill).toContainText(long.title);
      }
      if (state === "asks-to-close") {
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
      if (state.endsWith("snooze")) {
        await page.getByRole("button", { name: "Snooze", exact: true }).click();
        await expect(page.getByRole("menuitem", { name: "15 minutes" })).toBeVisible();
      }
      await page.mouse.move(1, 1);
      if (process.env.CAKE_VISUAL_PHONE_AUDIT)
        console.log(
          `${state}: ${(await phoneLayoutProblems(page)).join("; ") || "no problems"}; row ${JSON.stringify(await (state.startsWith("attention") ? attention : pill).boundingBox())}`,
        );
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
