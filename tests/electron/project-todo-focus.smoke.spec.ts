import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { openProjectChat, showTodos } from "./fixtures/workspace-navigation";
import { readStateDocument } from "../helpers/state-document";

const repository = resolve(import.meta.dirname, "../..");

for (const reducedMotion of [false, true]) {
  test(`focus toggling moves, scrolls and restores rows without changing their state (${reducedMotion ? "reduced motion" : "motion"})`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "cake-todo-focus-"));
    const project = join(directory, "project");
    const cakeHome = join(directory, "cake");
    const file = join(cakeHome, "state", "application.json");
    const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const items = Array.from({ length: 32 }, (_, index) => ({
      id: id(index),
      title: `Task ${index}`,
      description: `Findings for task ${index}.`,
      status: "",
      state: "open",
      revision: 0,
      associations: [],
      ...(index === 31 ? { needsAttention: true, attentionReason: "Review these findings" } : {}),
    }));
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      await mkdir(project);
      await mkdir(join(directory, "home"));
      await mkdir(join(cakeHome, "state"), { recursive: true });
      await writeFile(
        file,
        JSON.stringify({
          version: 10,
          data: {
            ...defaultApplicationState(),
            projects: [
              {
                path: project,
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
                todos: { ...emptyProjectTodos(), items },
              },
            ],
          },
        }),
      );
      app = await electron.launch({
        args: [repository],
        cwd: repository,
        env: {
          ...process.env,
          HOME: join(directory, "home"),
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: cakeHome,
          CAKE_ELECTRON_USER_DATA: join(directory, "user-data"),
          PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
      const page = await app.firstWindow();
      await page.emulateMedia({
        reducedMotion: reducedMotion ? "reduce" : "no-preference",
        colorScheme: reducedMotion ? "dark" : "light",
      });
      await page.setViewportSize({ width: 1500, height: 900 });
      await page
        .getByRole("navigation", { name: "Projects and global utilities" })
        .getByRole("button", { name: "Open Cake Chat", exact: true })
        .click();
      await openProjectChat(page, "Project");
      const composer = page.getByRole("combobox", { name: "Message Project Chat" });
      await expect(composer).toBeVisible();
      // To-dos live in the shared Workspace accessory since chat-first navigation (582d0fc7).
      const panel = await showTodos(page);
      const pane = panel.locator('[data-slot="todo-scroll-pane"]');
      const action = (index: number) =>
        panel.getByRole("button", { name: `Task ${index}`, exact: true });
      const category = (name: string) =>
        panel.locator(`[data-todo-id][data-todo-section="${name}"]`).locator("..");
      // Observe real native animation and scroll requests without replacing their implementations.
      await page.evaluate(() => {
        const animate = Element.prototype.animate;
        Object.defineProperty(Element.prototype, "animate", {
          configurable: true,
          value: function (
            this: HTMLElement,
            frames: Keyframe[],
            options: KeyframeAnimationOptions,
          ) {
            if (
              this.hasAttribute("data-animated-list-key") ||
              this.getAttribute("aria-hidden") === "true"
            ) {
              const records = JSON.parse(document.body.dataset.todoAnimations ?? "[]");
              records.push({
                id: this.dataset.animatedListKey,
                exit: this.getAttribute("aria-hidden") === "true",
                frames,
              });
              document.body.dataset.todoAnimations = JSON.stringify(records);
            }
            return Reflect.apply(animate, this, [frames, options]);
          },
        });
        const scrollTo = Element.prototype.scrollTo;
        Object.defineProperty(Element.prototype, "scrollTo", {
          configurable: true,
          value: function (this: HTMLElement, options: ScrollToOptions) {
            if (this.dataset.slot === "todo-scroll-pane") {
              const records = JSON.parse(document.body.dataset.todoScrolls ?? "[]");
              records.push(options);
              document.body.dataset.todoScrolls = JSON.stringify(records);
            }
            return Reflect.apply(scrollTo, this, [options]);
          },
        });
      });
      // Task 0 is the oldest row, below the virtualized fold; scroll to it with the wheel.
      const revealOldest = async () => {
        await pane.hover();
        await expect(async () => {
          await page.mouse.wheel(0, 800);
          await expect(action(0)).toBeInViewport({ timeout: 250 });
        }).toPass({ timeout: 10_000 });
      };
      await revealOldest();
      expect(await pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(200);
      await action(0).click();
      await expect(
        category("Current").getByRole("button", { name: "Task 0", exact: true }),
      ).toBeFocused();
      await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBe(0);
      const scrolls = () =>
        page.evaluate(() => JSON.parse(document.body.dataset.todoScrolls ?? "[]"));
      // The virtualized To-dos pane jumps to the top; row motion carries the animation (73be2e7c).
      // The list may settle its offset over several instant requests as rows measure; none of
      // them animates or targets anything but the top.
      const instantTop = (records: Array<{ top?: number; behavior?: string }>) =>
        records.length > 0 &&
        records.every((record) => record.top === 0 && record.behavior === "instant");
      expect(instantTop(await scrolls())).toBe(true);
      const motion = await page.evaluate(() =>
        JSON.parse(document.body.dataset.todoAnimations ?? "[]"),
      );
      // The virtualized pane replaced the animated row list (73be2e7c): rows move without
      // per-row animations in either motion preference.
      expect(motion).toEqual([]);
      await action(31).click();
      await expect(category("Current").locator("[data-todo-id]")).toHaveCount(1);
      await expect(action(0)).toHaveAttribute("aria-pressed", "false");
      expect(instantTop(await scrolls())).toBe(true);
      // Returning to all messages does not scroll the pane.
      const beforeClear = (await scrolls()).length;
      await page.getByRole("button", { name: "All messages", exact: true }).click();
      await expect(category("Current")).toHaveCount(0);
      await expect(action(31)).toHaveAttribute("aria-pressed", "false");
      expect(await scrolls()).toHaveLength(beforeClear);
      // Focus is a view operation: attention and item revisions have not changed on disk.
      const saved = (await readStateDocument(file)).data.projects[0].todos;
      expect(saved.items).toEqual(items);
      await action(31).click();
      await action(31).hover();
      await panel.getByRole("button", { name: "All messages: Task 31" }).click();
      await expect(
        category("Needs attention").getByRole("button", { name: "Task 31", exact: true }),
      ).toBeFocused();
      await expect(category("Needs attention").getByText("Review these findings")).toBeVisible();
      // Clearing Task 31 restored the top of the virtualized list.
      await revealOldest();
      await action(0).click();
      // Unrelated attention updates preserve scroll and the active composer, not the last focused row.
      await composer.fill("Keep this draft");
      // Scroll with the reader's wheel; the pointer then rests outside the pane.
      await pane.hover();
      await page.mouse.wheel(0, 120);
      await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      await page.mouse.move(1, 1);
      // Dismiss with the pointer: the row moves sections without scrolling the pane or
      // touching the composer draft.
      const dismiss = panel.getByRole("button", { name: "Dismiss attention: Task 31" });
      await action(31).hover();
      await dismiss.hover();
      await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      const top = await pane.evaluate((element) => element.scrollTop);
      const beforeDismiss = (await scrolls()).length;
      await dismiss.click();
      await expect(
        category("Active").getByRole("button", { name: "Task 31", exact: true }),
      ).toBeAttached();
      await expect(composer).toHaveValue("Keep this draft");
      // The pane issues no scroll request and stays scrolled. Removing the emptied Needs
      // attention header lets the list keep either the rows above or below it in place, so the
      // exact offset may move by that header's height.
      expect(await scrolls()).toHaveLength(beforeDismiss);
      const after = await pane.evaluate((element) => element.scrollTop);
      expect(after).toBeGreaterThan(0);
      expect(Math.abs(after - top)).toBeLessThanOrEqual(64);
      // Filtering preserves typing focus and, like focus moves, does not animate rows (73be2e7c).
      const search = panel.getByRole("searchbox", { name: "Search to-dos" });
      await search.fill("Task 0");
      await expect(search).toBeFocused();
      await expect(category("Current").locator("[data-todo-id]")).toHaveCount(1);
      const afterFilter = await page.evaluate(() =>
        JSON.parse(document.body.dataset.todoAnimations ?? "[]"),
      );
      expect(afterFilter).toEqual([]);
      await search.clear();
      await expect(search).toBeFocused();
      await action(0).hover();
      await panel.getByRole("button", { name: "All messages: Task 0" }).click();
      await expect(
        category("Active").getByRole("button", { name: "Task 0", exact: true }),
      ).toBeFocused();
      await expect(
        category("Active").getByRole("button", { name: "Task 0", exact: true }),
      ).toHaveAttribute("aria-pressed", "false");
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every(
            (window) => !window.isVisible() && !window.isFocused(),
          ),
        ),
      ).toBe(true);
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
