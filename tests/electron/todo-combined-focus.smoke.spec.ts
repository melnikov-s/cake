import { showTodos } from "./fixtures/workspace-navigation";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { expect, test } from "@playwright/test";
import { historyReads } from "./fixtures/history-edge";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import {
  findVisualCaptureScenario,
  taskRailsDialogue,
} from "../../scripts/visual-capture/scenarios";
import {
  CAKE_CHAT_SESSION_ID,
  PROJECT_CHAT_PREFIX,
} from "../../src/contracts/cake-chats/cake-chat-identity";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import {
  asked,
  clearPermanentChats,
  projectChatId,
  replied,
  seedPermanentChat,
  withChatMemory,
} from "../helpers/permanentChat";

const repository = resolve(import.meta.dirname, "../..");
const title = "Investigate slow project startup and repeated configuration reads";
const todoId = "00000000-0000-4000-8000-000000000011";
const otherTodoId = "00000000-0000-4000-8000-000000000012";
const latestUnrelated = "Unrelated history 809";
/** With its last turn, one page of Focus. */
const batch = (stage: string) =>
  Array.from({ length: 38 }, (_, index) => `${stage} owned range ${index + 1}`);
/** The scenario's linked session, whose dialogue has about the same times. */
const linked = ["How should agents capture Cake UI changes?", "Repository-owned visual checks"];
const original = [
  "Investigate slow project startup.",
  "I’ll trace project loading and compare the slow steps.",
  "Check repeated config reads too.",
  "I’m comparing the trace without changing code.",
  "Back to startup—compare a cold launch too.",
  "I’ll add a cold-launch comparison to the same investigation.",
];

for (const mode of [
  "project",
  "global",
  "history",
  "exhausted",
  "older-only",
  "global-older-only",
] as const) {
  test(`combines every repeated to-do section without folding (${mode})`, async ({}, testInfo) => {
    const root = await mkdtemp(join(tmpdir(), "cake-combined-focus-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    const globalChat = mode === "global" || mode === "global-older-only";
    const olderOnly = mode === "older-only" || mode === "global-older-only";
    const theme = globalChat ? "light" : "dark";
    await findVisualCaptureScenario("project-chat-task-rails")!.seed(paths, theme);
    const hash = createHash("sha256").update(paths.project).digest("hex");
    const entries: (typeof taskRailsDialogue)[number][] = [];
    if (mode === "history" || mode === "exhausted" || olderOnly) {
      // Large seeded chats can exceed 30s before Focus is available.
      test.setTimeout(120_000);
      let timestamp = 2_000_000_000_000;
      const append = (text: string, todoId: string, answer?: string) => {
        entries.push(asked(text, timestamp++, { todoId }));
        if (answer) entries.push(replied(answer, timestamp++));
      };
      for (let i = 0; i < (mode === "history" ? 1010 : 810); i += 1) {
        append(`Unrelated history ${i}`, otherTodoId);
        if ((mode === "history" && i === 199) || (olderOnly && i === 399)) {
          if (mode === "history") for (const text of batch("Middle")) append(text, todoId);
          append("Middle task update", todoId, "Middle task answer");
        }
      }
      if (mode === "history") for (const text of batch("Latest")) append(text, todoId);
      if (!olderOnly) append("Latest task update", todoId, "Latest task answer");
    }
    if (globalChat) {
      const file = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(file, "utf8"));
      // The global pane aggregates both scopes. Move the fixture to-dos so a
      // duplicate project row cannot silently open Project Chat instead.
      application.data.cakeChatTodos = application.data.projects[0].todos;
      application.data.projects[0].todos = emptyProjectTodos();
      await writeFile(file, JSON.stringify(application));
      await clearPermanentChats(paths.cakeHome);
    }
    if (mode === "history") {
      // This mode counts the ranges of one chat; a linked session would split them.
      const file = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(file, "utf8"));
      application.data.projects[0].todos.items[0].associations = [];
      await writeFile(file, JSON.stringify(application));
    }
    if (mode === "exhausted")
      await withChatMemory(paths.cakeHome, (memory) =>
        memory.subjectMessages({ subjectId: todoId, limit: 100 }).pipe(
          Effect.flatMap(({ messages }) =>
            memory.file(
              { chatId: projectChatId(paths.project) },
              messages.map(({ turnId }) => turnId),
              { _tag: "NewTopic", title: "Startup" },
            ),
          ),
        ),
      );
    // The scenario seeds Project Chat only.
    if (globalChat) await seedPermanentChat(paths.cakeHome, [...taskRailsDialogue, ...entries]);
    else if (entries.length)
      await seedPermanentChat(paths.cakeHome, entries, { project: paths.project });
    const app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: paths.cakeHome,
        CAKE_ELECTRON_USER_DATA: paths.userData,
        PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      if (mode === "exhausted") {
        await app.evaluate(({ ipcMain }) => {
          const reads = { focus: 0, local: 0 };
          Object.assign(globalThis, { focusReads: () => reads });
          ipcMain.on("cake:rpc:request", (_event, message) => {
            if (message?._tag !== "Request") return;
            if (message.tag === "projectTodos.focus") reads.focus++;
            if (message.tag === "sessionChats.history") reads.local++;
          });
        });
      }
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1400, height: 1800 });
      if (globalChat)
        await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
      else
        await page
          .getByRole("button", { name: /^Open Project Chat for / })
          .first()
          .click({ timeout: 90_000 });
      await expect(
        page.getByRole("combobox", {
          name: globalChat ? "Message Cake Chat" : "Message Project Chat",
        }),
      ).toBeVisible();
      const sessionId = globalChat ? CAKE_CHAT_SESSION_ID : `${PROJECT_CHAT_PREFIX}${hash}`;
      const pane = page.locator(`[data-slot="session-pane"][data-session-id="${sessionId}"]`);
      const transcript = pane.locator(".transcript").last();
      const originalDisclosure = async () => {
        const row = transcript
          .getByText(original[0]!, { exact: true })
          .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
        await expect(row).toBeVisible();
        const index = await row.getAttribute("data-transcript-item-index");
        // Virtual rows mount independently; DOM .first() need not be chronological.
        return transcript
          .locator(`[data-slot="task-section-header"][data-transcript-item-index="${index}"]`)
          .getByRole("button", { name: title, exact: true });
      };
      if (mode === "project" || mode === "global") {
        await transcript.evaluate((element) => {
          element.scrollTop = 0;
        });
        const disclosure = await originalDisclosure();
        await disclosure.click();
        await expect(disclosure).toHaveAttribute("aria-expanded", "false");
        await expect(transcript.getByText(original[0]!, { exact: true })).toHaveCount(0);
      }
      const panel = await showTodos(page);
      const row = panel.getByRole("button", { name: title, exact: true });
      const all = pane.getByRole("button", { name: "All messages", exact: true });
      const originalStart = transcript.getByText(original[0]!, { exact: true });
      const middle = transcript.getByText("Middle task answer", { exact: true });
      const edge = transcript.locator('[data-slot="history-edge"]');
      if (olderOnly) {
        const recent = transcript.getByText(latestUnrelated, { exact: true });
        await expect(recent).toBeVisible();
        await expect(middle).toHaveCount(0);
        const other = panel.getByRole("button", {
          name: "Improve project navigation",
          exact: true,
        });
        await other.click();
        await expect(other).toHaveAttribute("aria-pressed", "true");
        await expect(recent).toBeVisible();
      }
      await row.click();
      await expect(all).toBeVisible();
      if (olderOnly) {
        await expect(row).toHaveAttribute("aria-pressed", "true");
        await expect(middle).toBeVisible();
        await expect(transcript.getByText(/^Unrelated history /)).toHaveCount(0);
        await expect(transcript.getByText("No messages tagged to this to-do.")).toHaveCount(0);
        await expect(
          middle.locator('xpath=ancestor::*[@data-slot="transcript-item"]'),
        ).toHaveAttribute("aria-current", "true");
        // The short conversation leaves room, so its older ranges load without a click.
        await expect(originalStart).toBeAttached();
        await expect(edge).toHaveCount(0);
        await expect(transcript.getByRole("button", { name: "Show more" })).toHaveCount(0);
        await pane.screenshot({ path: testInfo.outputPath(`focus-${mode}.png`) });
        await all.click();
        await expect(all).toHaveCount(0);
        await transcript.evaluate((element) => element.scrollTo(0, element.scrollHeight));
        await expect(transcript.getByText(latestUnrelated, { exact: true })).toBeVisible();
        return;
      }
      if (mode === "exhausted") {
        await expect(transcript.getByText("Latest task answer", { exact: true })).toBeVisible();
        const reads = () =>
          app.evaluate((): { focus: number; local: number } =>
            Reflect.get(globalThis, "focusReads")(),
          );
        await expect.poll(async () => (await reads()).focus).toBeGreaterThan(0);
        const settled = await reads();
        expect(settled.local).toBe(0);
        for (let i = 0; i < 3; i++) {
          await transcript.evaluate((element) => {
            element.scrollTop = 0;
            element.dispatchEvent(new WheelEvent("wheel", { deltaY: -680, bubbles: true }));
          });
        }
        await expect(edge).toHaveCount(0);
        await expect(transcript.getByRole("button", { name: "Show more" })).toHaveCount(0);
        await expect(transcript.getByText("Search further back")).toHaveCount(0);
        await pane.screenshot({ path: testInfo.outputPath("focus-exhausted.png") });
        expect(await reads()).toEqual(settled);
        await pane.getByRole("button", { name: "All messages" }).click();
        await transcript.evaluate((element) => {
          element.scrollTop = 0;
        });
        await expect.poll(async () => (await reads()).local).toBeGreaterThan(0);
        return;
      }
      if (mode === "history") {
        await expect(transcript.getByText("Latest task answer", { exact: true })).toBeVisible();
        await pane.screenshot({ path: testInfo.outputPath("focus-sparse.png") });
        const ranges = transcript.locator('[data-slot="shared-todo-range"]');
        // At the very top the browser itself would not hold the text while a page lands above.
        const reads = await historyReads(app, "projectTodos.focus");
        for (const loaded of [2, 3]) {
          const beforeReads = await reads.count();
          const moved = await transcript.evaluate(async (element) => {
            const count = () => element.querySelectorAll('[data-slot="shared-todo-range"]').length;
            const before = count();
            const row = element.querySelector("[data-transcript-item-key]")!;
            element.scrollTop = 0;
            let y = row.getBoundingClientRect().y;
            for (let frame = 0; frame < 300; frame++) {
              // What the frame painted, after its layout corrections.
              await new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)),
              );
              const next = row.getBoundingClientRect().y;
              if (count() > before) return next - y;
              y = next;
            }
            return undefined;
          });
          expect(Math.abs(moved!)).toBeLessThanOrEqual(1);
          // Each depth change reauthorizes every preceding page as well as the new one.
          expect(await reads.afterLayout(transcript)).toBe(beforeReads + loaded);
          await expect(ranges).toHaveCount(loaded);
        }
        await expect(edge).toHaveCount(0);
        await expect(transcript.getByRole("button", { name: "Show more" })).toHaveCount(0);
      }
      await transcript.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect(transcript.locator('[data-slot="task-section-label"]')).toHaveCount(0);
      await expect(transcript.getByRole("button", { name: `${title}`, exact: true })).toHaveCount(
        0,
      );
      await expect(transcript.getByText("The command menu.", { exact: true })).toHaveCount(0);
      await expect(
        transcript.getByText("Separately, improve project navigation.", { exact: true }),
      ).toHaveCount(0);
      await expect(transcript.getByText(/^Unrelated history /)).toHaveCount(0);
      const expected =
        mode === "history"
          ? [
              ...original,
              ...batch("Middle"),
              "Middle task update",
              "Middle task answer",
              ...batch("Latest"),
              "Latest task update",
              "Latest task answer",
            ]
          : mode === "project"
            ? // Focus also shows what was said in the to-do's linked session, by time.
              [original[0]!, linked[0]!, original[1]!, linked[1]!, ...original.slice(2)]
            : original;
      for (const text of expected)
        await expect(transcript.getByText(text, { exact: true })).toHaveCount(1);
      const messages = await transcript
        .locator('[data-slot="transcript-item"]')
        .evaluateAll((rows) =>
          rows
            .sort(
              (a, b) =>
                Number(a.getAttribute("data-transcript-item-index")) -
                Number(b.getAttribute("data-transcript-item-index")),
            )
            .map((row) => row.querySelector('[data-slot="message-content"]')?.textContent),
        );
      expect(messages).toHaveLength(expected.length);
      for (const [index, text] of expected.entries()) expect(messages[index]).toContain(text);
      await page.mouse.move(1, 1);
      await pane.screenshot({ path: testInfo.outputPath(`combined-focus-${mode}-${theme}.png`) });
      await pane.getByRole("button", { name: "All messages" }).click();
      await transcript.evaluate((element) => {
        element.scrollTop = 0;
      });
      if (mode === "history") {
        // Focus read its ranges elsewhere; the chat's own transcript pages by itself.
        await expect(edge).toHaveCount(1);
        await expect(originalStart).toHaveCount(0);
        return;
      }
      const disclosure = await originalDisclosure();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(transcript.getByText(original[0]!, { exact: true })).toHaveCount(0);
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
        ),
      ).toBe(true);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
