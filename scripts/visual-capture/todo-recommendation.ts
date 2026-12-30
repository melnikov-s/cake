import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  browserRail,
  phoneLayoutProblems,
} from "../../tests/integration/fixtures/browser-navigation.ts";
import {
  asked,
  replied,
  seedPermanentChat,
  withChatMemory,
} from "../../tests/helpers/permanentChat";
import type { VisualCaptureScenario } from "./scenarios";

const states = [
  "default",
  "recent",
  "long-title",
  "attention",
  "attention-long-title",
  "attention-list",
  "attention-later",
  "asks-to-close",
] as const;

/** Every element of the bar has its vertical center on the center of the bar. */
export async function expectOneCenterLine(page: Page) {
  const bar = page.getByRole("group", { name: "Next to-do" });
  const centers = await bar.evaluate((group) => {
    const middle = (element: Element) => {
      const { top, height } = element.getBoundingClientRect();
      return Math.round((top + height / 2) * 100) / 100;
    };
    const cap = group.parentElement!;
    const { height, width } = cap.getBoundingClientRect();
    const buttons = [...group.querySelectorAll("button")]
      // The open list floats above the bar.
      .filter((button) => !button.closest('[data-slot="inset-sheet"]') && button.offsetWidth > 0)
      .map((button) => [button.getAttribute("aria-label") ?? button.textContent, middle(button)]);
    return {
      size: `${Math.round(width)}x${Math.round(height)}`,
      bar: middle(cap),
      pill: middle(group.querySelector('[data-slot="next-todo-label"]')!),
      text: middle(group.querySelector('[data-slot="next-todo-text"]')!),
      ...Object.fromEntries(buttons),
    } as Record<string, number | string>;
  });
  console.log(`centers ${JSON.stringify(centers)}`);
  for (const [name, center] of Object.entries(centers))
    if (typeof center === "number")
      expect(Math.abs(center - Number(centers.bar)), name).toBeLessThanOrEqual(0.5);
}

/** The same chat in the browser app, which alone has the phone layout. */
export const browserTodoRecommendationScenario = {
  name: "browser-todo-recommendation",
  description: "The next to-do above the message box, at phone size",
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
  createdAt: new Date(Date.now() - (20 - index) * 60_000).toISOString(),
  ...fields,
});
const search = todo(11, "Search misses files in new worktrees");
const long = todo(
  12,
  "Recover the unsent message after a cold start on phones when the connection to the Mac drops during sign-in",
);

const recent = todo(13, "Merge the two settings pages");

const waiting = [
  ["Remote access design", "Choose who can sign in"],
  [
    "Update Cake without interrupting sessions, side chats, running commands or the merge queue on any of the connected Macs",
    "Decide whether to start building commands that keep running through a Cake update, or wait until every session is idle",
  ],
  ["Plan usage chart", "Pick one of the three layouts"],
] as const;

export function interruptedDiscussionScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  const title = "Talk & Draw for Excalidraw";
  return {
    name: "interrupted-discussion",
    description: "Project Chat suggests resuming the design after a change of subject",
    states: ["default"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      const at = Date.now() - 60_000;
      const { chatId } = await seedPermanentChat(
        paths.cakeHome,
        [
          asked("Can we talk through an Excalidraw board as we draw?", at - 2, { topic: title }),
          replied(
            "Use temporary annotations for each explanation and send only a crop of the area you point to.",
            at - 1,
          ),
          asked("Let’s do that. Include a pause button too.", at),
          replied(
            "Pause will keep the current annotations visible until you continue. Ready to build it?",
            at + 1,
          ),
          asked("How does voice isolation work?", at + 2, { topic: "Voice isolation" }),
          replied(
            "It filters out background sounds before the microphone audio reaches the app.",
            at + 3,
          ),
        ],
        { project: paths.project },
      );
      const topics = await withChatMemory(paths.cakeHome, (memory) =>
        memory.recentSubjects({ chatId }, 2),
      );
      const subjectId = topics.find((topic) => topic.title === title)!.id;
      const file = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(file, "utf8"));
      const [project] = application.data.projects;
      project.todos = {
        selectedId: null,
        sequence: 0,
        deliveryToken: null,
        pending: [],
        items: [search],
      };
      project.todoRecommendations = {
        ranked: [],
        later: [],
        skips: {},
        discussions: [
          {
            subjectId,
            title,
            at,
            reason: "Temporary annotations, pause and targeted crops agreed.",
            nextStep: "Ready to build?",
          },
        ],
      };
      await writeFile(file, JSON.stringify(application));
      return close;
    },
    async prepare(page) {
      await openProjectChat(page);
      await expect(page.getByText("How does voice isolation work?")).toBeVisible();
      await expect(page.getByRole("button", { name: "Resume discussion: " + title })).toBeVisible();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
      await expectOneCenterLine(page);
    },
    region: (page) => page.locator('[data-slot="session-pane"]'),
  };
}

export function createTodoRecommendationScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  return {
    name: "todo-recommendation",
    description:
      "The next to-do above the message box: one that needs the user, else a suggested one, with the menu of Later, long titles and after two skips",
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
          recent,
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
      const bar = page.getByRole("group", { name: "Next to-do" });
      const later = bar.getByRole("button", { name: "Later", exact: true });
      const skip = bar.getByRole("button", { name: "Skip", exact: true });
      const clearAttention = async () => {
        await later.click({ timeout: 1_000 });
        await page.getByRole("menuitem", { name: "Clear attention" }).click({ timeout: 1_000 });
      };
      await expect(bar).toContainText("Needs you");
      await expect(bar).toContainText(waiting[0][0]);
      if (state === "attention-long-title") {
        await clearAttention();
        await expect(bar).toContainText(waiting[1][0]);
      }
      if (!state.startsWith("attention")) {
        for (const [title] of waiting) {
          await expect(bar).toContainText(title);
          await expect(later).not.toHaveAttribute("aria-disabled");
          await clearAttention();
          await expect(bar).not.toContainText(title);
        }
        await expect(bar).toContainText("Suggested");
        await expect(bar).toContainText(search.title);
      }
      if (state === "long-title" || state === "recent") {
        await expect(skip).not.toHaveAttribute("aria-disabled");
        await skip.click();
        await expect(bar).toContainText(long.title);
      }
      if (state === "recent") {
        await expect(skip).not.toHaveAttribute("aria-disabled");
        await skip.click();
        await expect(bar).toContainText(recent.title);
        await expect(bar).toContainText("Start it, or close it if it is no longer needed.");
        await expect(bar).not.toContainText("Open since");
      }
      if (state === "asks-to-close") {
        const keep = bar.getByRole("button", { name: "Keep" });
        // Every to-do twice, then the first one again.
        await expect(async () => {
          if (!(await keep.isVisible())) await skip.click({ timeout: 1_000 });
          await expect(keep).toBeVisible({ timeout: 300 });
        }).toPass({ timeout: 20_000 });
        await expect(bar).toContainText(search.title);
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
      if (state === "attention-later") {
        await later.click();
        await expect(page.getByRole("menuitem", { name: "15 minutes" })).toBeVisible();
      }
      if (state === "attention-list") {
        await bar.getByRole("button", { name: "1 of 3 to-dos that need you" }).click();
        await expect(page.getByRole("region", { name: "Needs you" }).first()).toBeVisible();
      }
      await page.mouse.move(1, 1);
      await expectOneCenterLine(page);
      if (process.env.CAKE_VISUAL_PHONE_AUDIT)
        console.log(
          `${state}: ${(await phoneLayoutProblems(page)).join("; ") || "no problems"}; row ${JSON.stringify(await bar.boundingBox())}`,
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
