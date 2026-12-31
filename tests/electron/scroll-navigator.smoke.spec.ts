import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { historyReads } from "./fixtures/history-edge";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import {
  fixtureDefaultPreset,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { UNKNOWN_TODO_TITLE } from "../../src/utils/topic-title";
import { installLocalModelHttpGuard } from "./main-harness";

const repository = resolve(import.meta.dirname, "../..");

// Two passages of one to-do share their heading, so a passage is known by its question.
const toggleCopy = "Should the button say ‘Show sidebar’ or ‘Open Workspace’?";
const toggleTooltip = "Back to the toggle: what should the tooltip say?";
const focusReturn = "Where should Escape return focus when Workspace closes?";

const atEdge = (transcript: Locator, side: "top" | "bottom") =>
  expect
    .poll(() =>
      transcript.evaluate(
        (el, edge) =>
          edge === "top" ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop,
        side,
      ),
    )
    .toBeLessThan(1);

async function expectEdges(navigator: Locator, above: boolean, below: boolean) {
  for (const [edge, more] of [
    ["top", above],
    ["bottom", below],
  ] as const) {
    const cue = navigator.locator(`[data-scroll-navigator-edge="${edge}"]`);
    await expect(cue).toBeVisible();
    await expect(cue).toHaveAttribute("data-state", more ? "more" : "boundary");
  }
  const top = above ? "More conversation above." : "Start of conversation.";
  const bottom = below ? "More conversation below." : "End of conversation.";
  await expect(navigator).toHaveAccessibleDescription(new RegExp(`^${top} ${bottom}`));
}

/** Holds every read of a history page until it is released, so a test can see the wait. */
async function holdHistory(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const channel = "cake:rpc:request";
    const listeners = ipcMain.listeners(channel) as ((...args: unknown[]) => void)[];
    const held: (() => void)[] = [];
    ipcMain.removeAllListeners(channel);
    ipcMain.on(channel, (...args) => {
      const deliver = () => listeners.forEach((listener) => listener(...args));
      const message = args[1] as { _tag?: string; tag?: string } | undefined;
      if (message?._tag === "Request" && message.tag === "sessionChats.history") held.push(deliver);
      else deliver();
    });
    Object.assign(globalThis, {
      releaseHistory: () => {
        ipcMain.removeAllListeners(channel);
        for (const listener of listeners) ipcMain.on(channel, listener);
        for (const deliver of held) deliver();
      },
    });
  });
  return () => app.evaluate(() => Reflect.get(globalThis, "releaseHistory")());
}

/** The first message on screen and where it is. */
const readingPosition = (transcript: Locator) =>
  transcript.evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    const rows = [...element.querySelectorAll<HTMLElement>("[data-transcript-anchor-id]")];
    const row = rows
      .filter((candidate) => candidate.getBoundingClientRect().bottom > top + 60)
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]!;
    return { id: row.dataset.transcriptAnchorId!, y: row.getBoundingClientRect().y };
  });
const rowY = (transcript: Locator, id: string) =>
  transcript.evaluate(
    (element, anchor) =>
      [...element.querySelectorAll<HTMLElement>("[data-transcript-anchor-id]")]
        .find((row) => row.dataset.transcriptAnchorId === anchor)
        ?.getBoundingClientRect().y,
    id,
  );

test("Project Chat ticks jump to each A → B → A passage without moving on reveal", async ({}, info) => {
  await withScrollNavigator("scroll-navigator", async (page) => {
    const navigator = page.getByRole("navigation", { name: "Scroll Navigator" }).last();
    const chat = page.locator('[data-slot="chat"]').last();
    const transcript = chat.getByRole("region", { name: "Conversation" });
    await findVisualCaptureScenario("assistant-markdown-code")!.prepare(page, "default");
    await expect(navigator).toHaveCount(0);
    await findVisualCaptureScenario("scroll-navigator")!.prepare(page, "default");
    const marks = navigator.locator("[data-scroll-navigator-mark]");
    await expect(marks).toHaveCount(4);
    const first = marks.nth(0);
    const linked = marks.nth(1);
    const topic = marks.nth(2);
    const last = marks.nth(3);
    await expect(topic).toHaveAccessibleName("Topic: Release note timing");
    await topic.click();
    await expect(topic).toHaveAttribute("aria-current", "location");
    const heading = transcript.getByRole("heading", { name: "Release note timing" });
    await expect(heading).toBeInViewport();
    await transcript.evaluate((el) => {
      el.scrollTop += 180;
    });
    await expect
      .poll(async () =>
        Math.round(
          (await heading
            .locator('xpath=ancestor::*[@data-slot="topic-section-header"]')
            .boundingBox())!.y - (await transcript.boundingBox())!.y,
        ),
      )
      .toBe(0);
    await page.mouse.move(400, 40);
    await chat.screenshot({ path: info.outputPath("topic-middle.png"), animations: "disabled" });
    const fold = transcript.getByRole("button", { name: "Release note timing", exact: true });
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await topic.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    for (const tick of [first, last])
      await expect(tick).toHaveAccessibleName("To-do: Name the Workspace toggle");
    await expect(linked).toHaveAccessibleName("To-do: Restore focus when Workspace closes");
    for (const tick of [last, first, linked, last, first]) {
      await tick.click();
      await expect(tick).toHaveAttribute("aria-current", "location");
      await expect(navigator.locator('[aria-current="location"]')).toHaveCount(1);
      await expect(
        transcript.getByText(
          tick === first ? toggleCopy : tick === last ? toggleTooltip : focusReturn,
          { exact: true },
        ),
      ).toBeInViewport();
    }
    await linked.hover();
    const lines = marks.locator(":scope > span:first-child");
    await expect
      .poll(() =>
        lines.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height } = node.getBoundingClientRect();
            return [Math.round(width), Number(height.toFixed(1))];
          }),
        ),
      )
      .toEqual([
        [16, 2.5],
        [16, 1.5],
        [8, 1.5],
        [8, 1.5],
      ]);
    await expect(linked).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const chatBox = (await chat.boundingBox())!;
    const navBox = (await navigator.boundingBox())!;
    expect(navBox.x + navBox.width).toBeGreaterThanOrEqual(chatBox.x + chatBox.width - 48);
    const colors = await lines.evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).backgroundColor),
    );
    expect(colors[2]).toBe(colors[3]);
    expect(colors[0]).not.toBe(colors[2]);
    await chat.screenshot({ path: info.outputPath("active-hover.png"), animations: "disabled" });
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(last).toHaveAttribute("aria-current", "location");
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(first).toHaveAttribute("aria-current", "location");
    const linkedHeading = transcript.getByText(focusReturn, { exact: true });
    await first.click();
    await expect(transcript.getByText(toggleCopy, { exact: true })).toBeInViewport();
    const reveal = linked.locator('[data-slot="scroll-navigator-label"]');
    const geometry = () =>
      transcript.evaluate((element) => [
        element.scrollTop,
        element.scrollWidth,
        element.clientWidth,
      ]);
    for (const [name, width] of [
      ["desktop", 1440],
      ["narrow", 760],
    ] as const) {
      await page.setViewportSize({ width, height: 1050 });
      await linked.click();
      await expect(linkedHeading).toBeInViewport();
      await page.mouse.move(1, 1);
      await linked.blur();
      await expect(reveal).toBeHidden();
      if (name === "narrow") expect((await chat.boundingBox())!.width).toBeLessThan(640);
      await chat.screenshot({
        path: info.outputPath(`${name}-normal.png`),
        animations: "disabled",
      });
      const before = await geometry();
      if (name === "desktop") await linked.hover();
      else {
        // Arrive with keyboard modality; the popover is also the focus affordance.
        await first.press("Tab");
        await expect(linked).toBeFocused();
      }
      await expect(reveal).toHaveCSS("opacity", "1");
      expect(await geometry()).toEqual(before);
      await chat.screenshot({
        path: info.outputPath(`${name}-expanded.png`),
        animations: "disabled",
      });
    }
    await linked.press("Enter");
    await expect(linkedHeading).toBeInViewport();
    await expect(linked).toBeFocused();
    const todo = transcript.getByRole("button", {
      name: "Focus to-do: Restore focus when Workspace closes",
    });
    await expect(todo).toBeVisible();
    await expect(todo).toHaveText("Restore focus when Workspace closes");
    await transcript.evaluate((element) => {
      element.scrollTop += 250;
    });
    await expect
      .poll(async () =>
        Math.round(
          (await transcript
            .locator('[data-slot="task-section-label"]')
            .filter({ hasText: "Restore focus when Workspace closes" })
            .boundingBox())!.y - (await transcript.boundingBox())!.y,
        ),
      )
      .toBe(0);
    await todo.click();
    await expect(
      page
        .getByRole("complementary", { name: "Workspace", exact: true })
        .getByRole("button", { name: "Restore focus when Workspace closes", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(navigator).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(marks).toHaveCount(4);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    // Leave the dynamic project sidebar; it intentionally overlays this gutter on hover.
    await page.mouse.move(360, 100);
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await expect(navigator).toHaveCount(0);
  });
});

test("the Scroll Navigator moves the highlight in both directions before changing pages", async ({}, info) => {
  await withScrollNavigator("scroll-navigator-long", async (page) => {
    const chat = page.locator('[data-slot="chat"]').last();
    const navigator = chat.getByRole("navigation", { name: "Scroll Navigator" });
    const transcript = chat.getByRole("region", { name: "Conversation" });
    await findVisualCaptureScenario("scroll-navigator-long")!.prepare(page, "default");
    const marks = navigator.locator("[data-scroll-navigator-mark]");
    const mark = (index: number) => navigator.locator(`[data-scroll-navigator-index="${index}"]`);
    const active = navigator.locator('[aria-current="location"]');
    const geometry = () =>
      navigator.locator('[data-slot="scroll-navigator-stops"]').evaluate((stops) => ({
        height: stops.getBoundingClientRect().height,
        slot: stops.querySelector("button")!.getBoundingClientRect().height,
      }));
    const capacity = async () => {
      const { height, slot } = await geometry();
      return Math.floor(height / slot);
    };
    const checkPage = async (index: number, start: number, size: number) => {
      await expect(active).toHaveAttribute("data-scroll-navigator-index", String(index));
      await expect(marks).toHaveCount(size);
      await expect(marks.first()).toHaveAttribute("data-scroll-navigator-index", String(start));
      await expect(marks.last()).toHaveAttribute(
        "data-scroll-navigator-index",
        String(start + size - 1),
      );
    };
    const activeY = async () => (await active.boundingBox())!.y;
    const scrollToStop = async (index: number, direction: -1 | 1) => {
      await expect
        .poll(
          async () => {
            const current = Number(await active.getAttribute("data-scroll-navigator-index"));
            if ((index - current) * direction > 0)
              await transcript.evaluate((el, step) => (el.scrollTop += step), direction * 80);
            return current;
          },
          { intervals: [50] },
        )
        .toBe(index);
    };
    const capture = (name: string) =>
      chat.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
    await expect(active).toBeVisible();
    const tall = await capacity();
    expect(tall).toBeGreaterThan(27);
    expect(tall).toBeLessThan(53);
    await checkPage(52, 53 - tall, tall);
    await expect(navigator).toHaveText("");
    await expect(active).toHaveAccessibleName("Topic: Shortcut hints");
    await expect(transcript.getByRole("heading", { name: "Shortcut hints" })).toBeInViewport();
    await atEdge(transcript, "bottom");
    await expectEdges(navigator, true, false);
    await capture("scroll-navigator-bottom");
    await mark(25).click();
    await checkPage(25, 53 - tall, tall);
    await expect(transcript.getByText(/^Workspace review 22:/)).toBeInViewport();
    // Fit exactly 20 slots so the 53 stops form pages 0–19, 20–39, 33–52.
    await page.setViewportSize({ width: 1440, height: 600 });
    const { height, slot } = await geometry();
    await page.setViewportSize({ width: 1440, height: 600 + Math.round(20.5 * slot - height) });
    await expect.poll(capacity).toBe(20);
    await checkPage(25, 20, 20);
    await expectEdges(navigator, true, true);
    await mark(24).press("Enter");
    await checkPage(24, 20, 20);
    await expect(mark(24)).toBeFocused();
    await mark(25).press("Enter");
    await checkPage(25, 20, 20);
    await mark(25).blur();
    await mark(26).hover();
    await expect(navigator.locator('[data-slot="scroll-navigator-label"]:visible')).toHaveCount(1);
    await page.mouse.move(400, 40);
    await expectEdges(navigator, true, true);
    await capture("scroll-navigator-middle");
    await mark(38).click();
    await page.mouse.move(400, 40);
    await checkPage(38, 20, 20);
    const middleY = await activeY();
    await scrollToStop(39, 1);
    await checkPage(39, 20, 20);
    expect(await activeY()).toBeGreaterThan(middleY);
    await scrollToStop(40, 1);
    await checkPage(40, 33, 20);
    const lowerY = await activeY();
    await capture("scroll-navigator-final-page-down");
    await scrollToStop(39, -1);
    await checkPage(39, 33, 20);
    expect(await activeY()).toBeLessThan(lowerY);
    await scrollToStop(37, -1);
    await checkPage(37, 33, 20);
    await capture("scroll-navigator-final-page-up");
    await mark(33).click();
    await checkPage(33, 33, 20);
    await scrollToStop(32, -1);
    await checkPage(32, 20, 20);
    await expectEdges(navigator, true, true);

    // Wheel browsing changes only the gutter, not the reading position or cues.
    await mark(32).hover();
    const scrollTop = () => transcript.evaluate((el) => el.scrollTop);
    const beforeBrowse = await scrollTop();
    await page.mouse.wheel(0, -120);
    await expect(marks.first()).toHaveAttribute("data-scroll-navigator-index", "14");
    expect(await scrollTop()).toBe(beforeBrowse);
    await expectEdges(navigator, true, true);
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await checkPage(0, 0, 20);
    await atEdge(transcript, "top");
    await expectEdges(navigator, false, true);
    await capture("scroll-navigator-top");
    // A historical owner can be outside the loaded open list. It keeps
    // its identity, but offers neither task edits nor duplicate conversion.
    await expect(mark(4)).toHaveAccessibleName(`To-do: ${UNKNOWN_TODO_TITLE}`);
    await mark(4).click();
    const historical = transcript
      .locator('[data-slot="task-section-header"]')
      .filter({ has: page.getByText(UNKNOWN_TODO_TITLE, { exact: true }) });
    await expect(historical).toBeInViewport();
    await expect(historical.getByRole("button", { name: "Make to-do" })).toHaveCount(0);
    await expect(historical.locator('[aria-label^="Focus to-do:"]')).toHaveCount(0);
    await expect(mark(5)).toHaveAccessibleName("To-do: Discuss the next milestone");
    await mark(5).click();
    await expect(transcript.getByText(/^Workspace review 2:/)).toBeInViewport();
    await expect(
      transcript.getByRole("button", { name: "Focus to-do: Discuss the next milestone" }),
    ).toBeInViewport();
    const reopen = transcript.getByRole("button", { name: "Reopen: Discuss the next milestone" });
    await reopen.hover();
    await capture("archived-heading");
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await checkPage(52, 33, 20);
    await page.mouse.move(400, 40);
    const topicHeader = transcript
      .locator('[data-slot="topic-section-header"]')
      .filter({ hasText: "Shortcut hints" });
    await expect(topicHeader).toBeInViewport();
    await expect(topicHeader.getByRole("checkbox")).toHaveCount(0);
    await topicHeader.getByRole("button", { name: "Make to-do" }).click();
    await expect(active).toHaveAccessibleName("To-do: Shortcut hints");
    const task = transcript.getByRole("button", { name: "Focus to-do: Shortcut hints" });
    await expect(task).toBeInViewport();
    await expect(topicHeader).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1050 });
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(task).toBeInViewport();
    await atEdge(transcript, "bottom");
    await capture("todo-bottom");
    await task.click();
    await expect(page.getByRole("button", { name: "All messages", exact: true })).toBeVisible();
    await expect(navigator).toHaveCount(0);
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    for (const text of [
      "How should we describe the shortcut?",
      "What about touch screens?",
      "Mention Escape in the tooltip.",
      "Keep the touch label short.",
    ])
      await expect(transcript.getByText(text, { exact: true })).toBeAttached();
  });
});

test("the Scroll Navigator bottom cue tracks the content fold on scroll, resize and streaming", async ({}, info) => {
  await withScrollNavigator("scroll-navigator-short", async (page, _restart, fixture) => {
    const model = fixture!;
    await findVisualCaptureScenario("scroll-navigator-short")!.prepare(page, "default");
    const chat = page.locator('[data-slot="chat"]').last();
    const transcript = chat.getByRole("region", { name: "Conversation" });
    const navigator = chat.getByRole("navigation", { name: "Scroll Navigator" });
    const stop = navigator.getByRole("button", { name: "Topic: Release checklist" });
    await expect(stop).toHaveAttribute("aria-current", "location");
    await expect(navigator.getByRole("button")).toHaveCount(1);
    await expect(
      navigator.locator('[data-scroll-navigator-mark] + [data-scroll-navigator-edge="bottom"]'),
    ).toBeVisible();
    await expectEdges(navigator, false, false);
    await chat.screenshot({
      path: info.outputPath("scroll-navigator-short.png"),
      animations: "disabled",
    });

    await page.setViewportSize({ width: 1100, height: 420 });
    await atEdge(transcript, "bottom");
    await expectEdges(navigator, true, false);
    await transcript.hover({ position: { x: 80, y: 110 } });
    await page.mouse.wheel(0, -2_000);
    await atEdge(transcript, "top");
    await expectEdges(navigator, false, true);
    const latest = transcript
      .getByText("Review point 7. Check the same behavior with the Workspace pane closed.")
      .locator('xpath=ancestor::*[@data-slot="message-content"]');
    const composer = chat.locator('[data-slot="composer-stack"]');
    const scrollTop = () => transcript.evaluate((el) => el.scrollTop);
    const composerGap = async (message: Locator) => {
      const [body, stack] = await Promise.all([message.boundingBox(), composer.boundingBox()]);
      return stack!.y - (body!.y + body!.height);
    };
    const gap = () => composerGap(latest);
    const scroll = (pixels: number) =>
      transcript.evaluate((el, dy) => (el.scrollTop += dy), pixels);
    await expect(latest).toBeAttached();
    await scroll(8 - (await gap()));
    await expect.poll(gap).toBeGreaterThan(6);
    await expect.poll(gap).toBeLessThan(10);
    // There is still blank space to scroll through below the last message.
    expect(
      await transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
    ).toBeGreaterThan(20);
    await expectEdges(navigator, true, false);
    await chat.screenshot({
      path: info.outputPath("dot-latest-visible.png"),
      animations: "disabled",
    });

    await scroll(-16);
    await expect.poll(gap).toBeLessThan(-6);
    await expectEdges(navigator, true, true);
    await scroll(-24);
    await expect.poll(gap).toBeLessThan(-30);
    await chat.screenshot({
      path: info.outputPath("arrow-latest-clipped.png"),
      animations: "disabled",
    });
    await scroll(40);
    await expectEdges(navigator, true, false);

    const beforeResize = await scrollTop();
    await page.setViewportSize({ width: 1100, height: 396 });
    await expect.poll(gap).toBeLessThan(-6);
    await expectEdges(navigator, true, true);
    expect(await scrollTop()).toBe(beforeResize);
    await page.setViewportSize({ width: 1100, height: 420 });
    await expect.poll(gap).toBeGreaterThan(6);
    await expectEdges(navigator, true, false);
    await expect(stop).toHaveAttribute("aria-current", "location");
    // Tall enough for another exchange above the recommended to-do and the message box.
    await page.setViewportSize({ width: 1440, height: 1400 });
    await expectEdges(navigator, false, false);

    // Button sends leave the released reading position alone. One streaming
    // message first fits, then grows below the fold without a reader scroll.
    await chat
      .getByRole("combobox", { name: "Message Project Chat" })
      .fill("Add another release check.");
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => model.assistantRequests.length).toBe(1);
    model.write("A short release check.");
    const shortReply = transcript.getByText("A short release check.", { exact: true });
    await expect(shortReply).toBeInViewport();
    await expect
      .poll(() =>
        composerGap(shortReply.locator('xpath=ancestor::*[@data-slot="message-content"]')),
      )
      .toBeGreaterThan(0);
    await expectEdges(navigator, false, false);
    model.write(
      [
        "",
        ...Array.from(
          { length: 60 },
          (_, index) => `Check ${index + 1}: verify the newest output.`,
        ),
        "Final release check.",
      ].join("\n\n"),
    );
    const finalReply = transcript.getByText("Final release check.", { exact: true });
    await expect(finalReply).toBeAttached();
    await atEdge(transcript, "top");
    const finalBody = finalReply.locator('xpath=ancestor::*[@data-slot="message-content"]');
    await expect.poll(() => composerGap(finalBody)).toBeLessThan(0);
    await expectEdges(navigator, false, true);
    await chat.locator("[data-chat-scroll-to-bottom]").click();
    await expect(finalReply).toBeInViewport();
    await atEdge(transcript, "bottom");
    await expectEdges(navigator, true, false);
    model.write("\n\nOne more streamed check.");
    await expect(
      transcript.getByText("One more streamed check.", { exact: true }),
    ).toBeInViewport();
    await atEdge(transcript, "bottom");
    await expectEdges(navigator, true, false);
    const stopResponse = chat.getByRole("button", { name: "Stop", exact: true });
    await expect(stopResponse).toBeVisible();
    model.release();
    await expect(stopResponse).toBeHidden();
    await atEdge(transcript, "bottom");
    await expectEdges(navigator, true, false);
  });
});

test("cold Project Chat navigates indexed sections without loading intervening messages", async ({}, info) => {
  await withScrollNavigator("scroll-navigator-paged", async (firstPage, restart, _model, app) => {
    const scenario = findVisualCaptureScenario("scroll-navigator-paged")!;
    await scenario.prepare(firstPage, "default");
    await expect(firstPage.getByRole("navigation", { name: "Scroll Navigator" }).last())
      .toHaveAttribute("data-scroll-navigator-count", "545", { timeout: 30_000 })
      .catch(async (error) => {
        const diagnostics = await firstPage
          .getByRole("button", { name: "Retry section index" })
          .evaluateAll((nodes) => nodes.map((node) => node.parentElement?.textContent));
        await info.attach("Index diagnostics", {
          contentType: "text/plain",
          body: JSON.stringify(diagnostics),
        });
        throw error;
      });

    const page = await restart();
    const reads = await historyReads(app(), "sessionChats.history");
    await scenario.prepare(page, "default");
    const chat = page.locator('[data-slot="chat"]').last();
    const transcript = chat.getByRole("region", { name: "Conversation" });
    const navigator = chat.getByRole("navigation", { name: "Scroll Navigator" });
    const mark = (index: number) => navigator.locator(`[data-scroll-navigator-index="${index}"]`);
    const ticks = navigator.locator("[data-scroll-navigator-mark]");
    const active = navigator.locator('[aria-current="location"]');
    const count = async () => Number(await transcript.getAttribute("data-transcript-loaded-parts"));
    await expect(navigator).toHaveAttribute("data-scroll-navigator-count", "545");
    // The final turn alone exceeds the recent page. Its original question
    // and every indexed boundary are off-page; the continuation isn't a stop.
    await expect(
      transcript.getByText("Final turn continuation 231", { exact: true }),
    ).toBeInViewport();
    await expect(transcript.getByText("What about touch screens?", { exact: true })).toHaveCount(0);
    await expect(mark(544)).toHaveAccessibleName("Topic: Shortcut hints");
    await expect(mark(544)).toHaveAttribute("aria-current", "location");
    const pageSize = await ticks.count();
    await expect(ticks.first()).toHaveAttribute(
      "data-scroll-navigator-index",
      String(545 - pageSize),
    );
    const initial = await count();
    expect(initial).toBeLessThanOrEqual(202);
    await atEdge(transcript, "bottom");
    await expectEdges(navigator, true, false);
    const initialReads = await reads.count();
    // Even at the physical start of the recent page, earlier history exists.
    // Reaching it loads one page above, and only one.
    await transcript.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(count).toBeGreaterThan(initial);
    const recent = await count();
    expect(recent).toBeLessThanOrEqual(initial + 202);
    expect(await reads.afterLayout(transcript)).toBe(initialReads + 1);
    expect(await count()).toBe(recent);
    await expectEdges(navigator, true, true);
    await transcript.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await atEdge(transcript, "bottom");
    await chat.screenshot({
      path: info.outputPath("reply-only-page-after-restart.png"),
      animations: "disabled",
    });
    // Browse section metadata, leaving the recent message window and its cues intact.
    await ticks.last().press("Home");
    await expectEdges(navigator, true, false);
    for (const [index, name] of [
      [0, "To-do: Name the Workspace toggle"],
      [1, "To-do: Restore focus when Workspace closes"],
      [2, "Topic: Release note timing"],
      [3, "To-do: Name the Workspace toggle"],
    ] as const)
      await expect(mark(index)).toHaveAccessibleName(name);
    expect(await count()).toBe(recent);
    await expect(
      transcript.getByText("When should we publish the release notes?", { exact: true }),
    ).toHaveCount(0);
    await mark(2).press("Enter");
    await expect(mark(2)).toBeFocused();
    await expect(mark(2)).toHaveAttribute("aria-current", "location");
    await expect(transcript.getByRole("heading", { name: "Release note timing" })).toBeInViewport();
    await expect(
      transcript.getByText("When should we publish the release notes?", { exact: true }),
    ).toBeInViewport();
    await expect(
      transcript.getByText("Publish them with the next release. Mention the keyboard fix.", {
        exact: true,
      }),
    ).toBeInViewport();
    await mark(2).hover();
    await chat.screenshot({
      path: info.outputPath("cross-boundary-jump-after-restart.png"),
      animations: "disabled",
    });
    const olderReads = await reads.count();
    const older = await count();
    expect(older).toBeLessThanOrEqual(202);
    expect(await reads.afterLayout(transcript)).toBe(olderReads);
    expect(await count()).toBe(older);
    // The next page loads before the reader reaches the end of this one.
    await transcript.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(count).toBe(older + 200);
    await transcript.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight * 3;
    });
    await expect
      .poll(async () => Number(await active.getAttribute("data-scroll-navigator-index")))
      .toBeGreaterThan(100);

    await ticks.last().press("Home");
    // Show both nearby A occurrences are independently addressable.
    await mark(3).click();
    await expect(transcript.getByText(toggleTooltip, { exact: true })).toBeInViewport();
    await mark(3).press("Home");
    await expect(mark(0)).toBeVisible();
    await mark(0).click();
    await expect(transcript.getByText(toggleCopy, { exact: true })).toBeInViewport();
    await transcript.evaluate((el) => {
      el.scrollTop = 0;
    });
    await atEdge(transcript, "top");
    await expectEdges(navigator, false, true);
    await mark(2).click();
    await mark(2).hover();
    await chat.screenshot({
      path: info.outputPath("older-stop-after-cold-restart.png"),
      animations: "disabled",
    });
    // Historical attribution changes update the same indexed occurrence in place.
    await transcript.getByRole("button", { name: "Make to-do" }).click();
    await expect(mark(2)).toHaveAccessibleName("To-do: Release note timing");
    await expect(navigator).toHaveAttribute("data-scroll-navigator-count", "545");
    // This heading's page reaches the recent messages, so the jump lands in the live chat.
    await mark(2).press("End");
    await mark(544).click();
    const lastQuestion = transcript.getByText("How should we describe the shortcut?", {
      exact: true,
    });
    await expect(lastQuestion).toBeInViewport();
    await expect.poll(count).toBeGreaterThan(recent - 1);
    const landed = (await lastQuestion.boundingBox())!.y;
    // test-time: measurement — Measure anchor drift during Chromium layout and ResizeObserver delivery, outside the JS clock.
    await page.waitForTimeout(500);
    expect(Math.abs((await lastQuestion.boundingBox())!.y - landed)).toBeLessThanOrEqual(1);
    const live = await count();
    await chat.locator("[data-chat-scroll-to-bottom]").click();
    await expect(
      transcript.getByText("Final turn continuation 231", { exact: true }),
    ).toBeInViewport();
    await atEdge(transcript, "bottom");
    expect(await count()).toBe(live);
    await chat.screenshot({
      path: info.outputPath("latest-stop-after-return.png"),
      animations: "disabled",
    });
    // Navigate into a different old window, then page from its own earlier
    // cursor and exercise keyboard message selection inside that window.
    await mark(544).press("Home");
    for (let i = 0; i < 5; i++) await ticks.first().press("PageDown");
    const middle = Number(await ticks.first().getAttribute("data-scroll-navigator-index"));
    await ticks.first().press("PageUp");
    await expect(ticks.first()).toHaveAttribute(
      "data-scroll-navigator-index",
      String(middle - pageSize),
    );
    await ticks.first().press("PageDown");
    await mark(middle).click();
    await expect(mark(middle)).toHaveAttribute("aria-current", "location");
    await transcript.press("ArrowUp");
    await expect(
      transcript.locator('[data-slot="transcript-item"][aria-current="true"]'),
    ).toBeInViewport();
    await transcript.press("Escape");
    // The window starts shortly before the heading, so reading up from it can already load a page.
    await expect(
      transcript.locator('[data-slot="transcript-item"][aria-current="true"]'),
    ).toHaveCount(0);
    const middleReads = await reads.count();
    const middleParts = await count();
    // Rows measured on the way up can end the browser's animated Home early; press it again then.
    await expect
      .poll(async () => {
        const parts = await count();
        if (parts === middleParts) await transcript.press("Home");
        return parts;
      })
      .toBeGreaterThan(middleParts);
    expect(await reads.afterLayout(transcript)).toBeLessThanOrEqual(middleReads + 2);
    // One more page at most, if the last press came while the first page landed.
    expect(await count()).toBeLessThanOrEqual(middleParts + 402);
    await expectEdges(navigator, true, true);
    // The down arrow goes straight to the latest message, from any window.
    await chat.locator("[data-chat-scroll-to-bottom]").click();
    await expect(transcript.getByRole("heading", { name: "Shortcut hints" })).toBeInViewport();
    await atEdge(transcript, "bottom");
    expect(await count()).toBe(live);

    // On a very tall screen, what follows this heading does not reach far enough, so a newer page
    // loads as soon as the reader lands. The heading stays where it is.
    await page.setViewportSize({ width: 1440, height: 16_000 });
    await ticks.last().press("Home");
    await mark(2).click();
    const question = transcript.getByText("When should we publish the release notes?", {
      exact: true,
    });
    await expect(question).toBeInViewport();
    await expect.poll(count).toBe(older + 200);

    // Right under its heading, at the top of the screen.
    await expect(async () => {
      const top = (await question.boundingBox())!.y - (await transcript.boundingBox())!.y;
      expect(top).toBeGreaterThan(0);
      expect(top).toBeLessThan(150);
    }).toPass({ timeout: 5_000 });
  });
});

test("a reader scrolls from the first message into the live chat without a click", async ({}, info) => {
  await withScrollNavigator("scroll-navigator-paged", async (page, _restart, model, app) => {
    await findVisualCaptureScenario("scroll-navigator-paged")!.prepare(page, "default");
    const chat = page.locator('[data-slot="chat"]').last();
    const transcript = chat.getByRole("region", { name: "Conversation" });
    const navigator = chat.getByRole("navigation", { name: "Scroll Navigator" });
    const count = async () => Number(await transcript.getAttribute("data-transcript-loaded-parts"));
    const endDistance = () =>
      transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    const active = navigator.locator('[aria-current="location"]');
    const newerEdge = transcript.locator('[data-slot="history-edge"][data-side="newer"]');
    await expect(navigator).toHaveAttribute("data-scroll-navigator-count", "545", {
      timeout: 30_000,
    });
    await navigator.locator("[data-scroll-navigator-mark]").last().press("Home");
    await navigator.locator('[data-scroll-navigator-index="0"]').click();
    await expect(transcript.getByText(toggleCopy, { exact: true })).toBeInViewport();
    await expect(newerEdge).toHaveCount(1);
    const firstPage = await count();

    // Hold the next page to see the end of this one, then let it in under the reader.
    const release = await holdHistory(app());
    await transcript.hover({ position: { x: 80, y: 300 } });
    while ((await endDistance()) >= 1) {
      await page.mouse.wheel(0, 4_000);
      // test-time: measurement — Pace a sustained gesture on Chromium’s native wheel and compositor clock.
      await page.waitForTimeout(30);
    }
    await expect(newerEdge.getByRole("status", { name: "Loading newer messages" })).toBeVisible();
    await expect(transcript.getByRole("button", { name: /^(Load|Show) / })).toHaveCount(0);
    await chat.screenshot({ path: info.outputPath("old-page-end-before.png") });
    const held = await readingPosition(transcript);
    await release();
    await expect.poll(count).toBeGreaterThan(firstPage);
    // test-time: measurement — Measure drift as Chromium lays out and recycles virtual rows after the IPC page arrives.
    await page.waitForTimeout(300);
    expect(Math.abs((await rowY(transcript, held.id))! - held.y)).toBeLessThanOrEqual(1);
    await chat.screenshot({ path: info.outputPath("old-page-end-after.png") });

    // Only the wheel from here. No page may move the text while it is read.
    let rejoined: { id: string; y: number } | undefined;
    for (let step = 0; step < 400 && (await endDistance()) >= 1; step++) {
      const inWindow = (await newerEdge.count()) > 0;
      const before = await readingPosition(transcript);
      // Slow down where the next page arrives.
      const delta = (await endDistance()) < 4_000 ? 200 : 2_500;
      await page.mouse.wheel(0, delta);
      const frames = await transcript.evaluate(async (element, id) => {
        const ys: (number | undefined)[] = [];
        for (let frame = 0; frame < 8; frame++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          ys.push(
            [...element.querySelectorAll<HTMLElement>("[data-transcript-anchor-id]")]
              .find((row) => row.dataset.transcriptAnchorId === id)
              ?.getBoundingClientRect().y,
          );
        }
        return ys;
      }, before.id);
      if (delta === 200)
        for (const y of frames) {
          expect(y, JSON.stringify({ step, before, frames })).toBeDefined();
          expect(y! - before.y, JSON.stringify({ step, before, frames })).toBeLessThanOrEqual(3);
          expect(y! - before.y, JSON.stringify({ step, before, frames })).toBeGreaterThanOrEqual(
            -delta - 3,
          );
        }
      if (inWindow && !rejoined && (await newerEdge.count()) === 0) {
        rejoined = await readingPosition(transcript);
        // test-time: measurement — Measure late compositor movement after the native wheel scroll and reader-anchor correction.
        await page.waitForTimeout(300);
        expect(Math.abs((await rowY(transcript, rejoined.id))! - rejoined.y)).toBeLessThanOrEqual(
          1,
        );
        await chat.screenshot({ path: info.outputPath("rejoined-live-chat.png") });
      }
    }
    expect(rejoined).toBeDefined();
    await expect(
      transcript.getByText("Final turn continuation 231", { exact: true }),
    ).toBeInViewport();
    await expectEdges(navigator, true, false);
    expect(await count()).toBeGreaterThan(1_400);

    // A new reply appears here and is followed.
    await chat
      .getByRole("combobox", { name: "Message Project Chat" })
      .fill("Is the shortcut hint final?");
    await chat.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => model!.assistantRequests.length).toBe(1);
    model!.write(
      Array.from({ length: 40 }, (_, index) => `Shortcut answer ${index + 1}.`).join("\n\n"),
    );
    await expect(transcript.getByText("Shortcut answer 40.", { exact: true })).toBeInViewport();
    await atEdge(transcript, "bottom");
    model!.write("\n\nThe hint is final.");
    await expect(transcript.getByText("The hint is final.", { exact: true })).toBeInViewport();
    await atEdge(transcript, "bottom");
    await chat.screenshot({ path: info.outputPath("live-reply-followed.png") });
    model!.release();
    await expect(chat.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
    await atEdge(transcript, "bottom");

    // Reopening the chat returns to a message that the reader reached in the old pages.
    await transcript.hover({ position: { x: 80, y: 300 } });
    while (Number(await active.getAttribute("data-scroll-navigator-index")) > 530) {
      await page.mouse.wheel(0, -4_000);
      // test-time: measurement — Pace a sustained gesture on Chromium’s native wheel and compositor clock.
      await page.waitForTimeout(50);
    }
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const left = await readingPosition(transcript);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    await expect
      .poll(async () => Math.abs(((await rowY(transcript, left.id)) ?? Infinity) - left.y))
      .toBeLessThanOrEqual(1);
  });
});

async function withScrollNavigator(
  name:
    | "scroll-navigator"
    | "scroll-navigator-short"
    | "scroll-navigator-long"
    | "scroll-navigator-paged",
  run: (
    page: Page,
    restart: () => Promise<Page>,
    model: Awaited<ReturnType<typeof startFixtureModelServer>> | undefined,
    app: () => ElectronApplication,
  ) => Promise<void>,
) {
  test.setTimeout(name === "scroll-navigator-paged" ? 180_000 : 90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-scroll-navigator-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = findVisualCaptureScenario(name)!;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let model: Awaited<ReturnType<typeof startFixtureModelServer>> | undefined;
  try {
    await scenario.seed(paths, name === "scroll-navigator" ? "dark" : "light");
    if (name === "scroll-navigator-short" || name === "scroll-navigator-paged") {
      model = await startFixtureModelServer();
      await writeFixtureModels(paths.cakeHome, model);
      const file = join(paths.cakeHome, "state", "application.json");
      const state = JSON.parse(await readFile(file, "utf8"));
      Object.assign(state.data, fixtureDefaultPreset());
      await writeFile(file, JSON.stringify(state));
    }
    const windowState = join(paths.userData, "window-state.json");
    const openingState = await readFile(windowState, "utf8");
    const restart = async () => {
      if (app) {
        await app.close();
        // Keep the prior transcript/index on disk, but start from the fixture's
        // known shell route rather than racing an outgoing window-state save.
        await writeFile(windowState, openingState);
      }
      app = await electron.launch({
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
      if (model) await installLocalModelHttpGuard(app, model.origin);
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1050 });
      return page;
    };
    await run(await restart(), restart, model, () => app!);
  } finally {
    await app?.close();
    await model?.close();
    await rm(root, { recursive: true, force: true });
  }
}
