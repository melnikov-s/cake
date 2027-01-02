import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import {
  defaultProjectSettings,
  type ApplicationState,
} from "../../src/contracts/application/application-data";
import { seedSessionChanges } from "../../tests/fixtures/session-changes";
import type { VisualCaptureScenario } from "./scenarios";

const git = (cwd: string, ...args: string[]) => promisify(execFile)("git", args, { cwd });
let checkout = "";

/** One of My sessions with three commits, whose user adds it to the real merge queue. */
export const addToMergeQueueScenario: VisualCaptureScenario = {
  name: "add-to-merge-queue",
  description: "One of My sessions in the merge queue: the button, the wait, and how it ends",
  states: ["default", "queued", "conflict", "merged"],
  async seed(paths, theme) {
    checkout = paths.project;
    const { worktree } = await seedSessionChanges(paths, theme);
    await git(worktree, "reset", "--hard");
    await git(worktree, "clean", "-fd");
    const file = join(paths.cakeHome, "state", "application.json");
    const document = JSON.parse(await readFile(file, "utf8")) as { data: ApplicationState };
    const settings = {
      ...defaultProjectSettings(),
      mergeCheckCommand: "git diff --check HEAD",
      mergeBatchStart: "manual" as const,
    };
    const projects = document.data.projects.map(({ todos: _todos, ...project }) => ({
      ...project,
      settings,
    }));
    await writeFile(file, JSON.stringify({ ...document, data: { ...document.data, projects } }));
  },
  async prepare(page, state) {
    const openSession = async () => {
      await page.getByRole("button", { name: "Search sessions", exact: true }).click();
      const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
      await search.getByRole("combobox", { name: "Search session titles" }).fill("Review changes");
      await search.getByRole("option").filter({ hasText: "Review changes" }).click();
    };
    await openSession();
    await page
      .getByRole("group", { name: "Workspace content" })
      .getByRole("button", { name: /^Project Sessions,/ })
      .click();
    const pill = page.getByTestId("worktree-pill");
    const add = pill.getByRole("button", { name: "Add to merge queue", exact: true });
    await expect(add).toBeEnabled({ timeout: 30_000 });
    if (state === "conflict") {
      await writeFile(join(checkout, "src/review-pane.ts"), "export const paneWidth = 300;\n");
      await git(checkout, "commit", "-am", "Narrow the pane");
    }
    if (state !== "default") {
      await add.click();
      await expect(
        pill.getByRole("button", { name: "Take out of merge queue", exact: true }),
      ).toBeVisible();
      await expect(pill.getByText("In merge queue")).toBeVisible();
    }
    if (state === "conflict" || state === "merged") {
      await page.getByRole("button", { name: /^Merge queue: / }).click();
      await page.getByRole("button", { name: "Check and merge all", exact: true }).click();
      await openSession();
      if (state === "conflict") await expect(pill).toContainText(/conflict/i, { timeout: 60_000 });
      else
        await expect(pill.getByRole("img", { name: "Merged worktree" })).toBeVisible({
          timeout: 60_000,
        });
    }
    if (state === "merged")
      await expect(
        pill.getByRole("button", { name: "Take out of merge queue", exact: true }),
      ).toHaveCount(0);
    // The model of the seeded messages does not exist.
    await page
      .getByRole("alert")
      .getByRole("button", { name: /dismiss|close/i })
      .click();
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) => page.locator("body"),
};
