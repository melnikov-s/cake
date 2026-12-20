import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");

test("Project Chat ticks jump to each A → B → A passage without moving on reveal", async ({}, info) => {
  await withTimeline(false, async (page) => {
    const timeline = page.getByRole("navigation", { name: "Transcript timeline" }).last();
    const chat = page.locator('[data-slot="chat"]').last();
    const transcript = chat.getByRole("region", { name: "Conversation" });
    await findVisualCaptureScenario("assistant-markdown-code")!.prepare(page, "default");
    await expect(timeline).toHaveCount(0);
    await findVisualCaptureScenario("chat-topic-timeline")!.prepare(page, "default");
    const marks = timeline.locator("[data-timeline-mark]");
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
      await expect(timeline.locator('[aria-current="location"]')).toHaveCount(1);
      await expect(
        transcript.getByRole("heading", {
          name:
            tick === first
              ? "Workspace toggle copy"
              : tick === last
                ? "Workspace tooltip"
                : "Keyboard focus after closing Workspace",
        }),
      ).toBeInViewport();
    }
    await linked.hover();
    const lines = marks.locator(":scope > span:first-child");
    await expect
      .poll(() =>
        lines.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height } = node.getBoundingClientRect();
            return [Math.round(width), height];
          }),
        ),
      )
      .toEqual([
        [24, 6],
        [20, 4],
        [12, 2],
        [12, 2],
      ]);
    await expect(linked).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const colors = await lines.evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).backgroundColor),
    );
    expect(colors[0]).toBe(colors[3]);
    expect(colors[0]).not.toBe(colors[1]);
    await chat.screenshot({ path: info.outputPath("active-hover.png"), animations: "disabled" });
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(last).toHaveAttribute("aria-current", "location");
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(first).toHaveAttribute("aria-current", "location");
    const linkedHeading = transcript.getByRole("heading", {
      name: "Keyboard focus after closing Workspace",
    });
    await first.click();
    await expect(
      transcript.getByRole("heading", { name: "Workspace toggle copy" }),
    ).toBeInViewport();
    const reveal = linked.locator('[data-slot="timeline-label"]');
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
      name: "Show in To-do: Restore focus when Workspace closes",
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
    ).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 1050 });
    await page
      .getByRole("complementary", { name: "Workspace" })
      .getByRole("button", { name: "Restore focus when Workspace closes", exact: true })
      .click();
    await expect(timeline).toHaveCount(0);
    await page.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(marks).toHaveCount(4);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    // Leave the dynamic project sidebar; it intentionally overlays this gutter on hover.
    await page.mouse.move(360, 100);
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await expect(timeline).toHaveCount(0);
  });
});

test("timeline fills the rail and slides with the current occurrence", async ({}, info) => {
  await withTimeline(true, async (page) => {
    const chat = page.locator('[data-slot="chat"]').last();
    const timeline = chat.getByRole("navigation", { name: "Transcript timeline" });
    const transcript = chat.getByRole("region", { name: "Conversation" });
    await findVisualCaptureScenario("chat-topic-timeline-long")!.prepare(page, "default");
    const marks = timeline.locator("[data-timeline-mark]");
    const mark = (index: number) => timeline.locator(`[data-timeline-index="${index}"]`);
    const active = timeline.locator('[aria-current="location"]');
    // Resize replaces the first mark as the visible window slides. Read both
    // dimensions in one frame so the measured button cannot detach between reads.
    const capacity = () =>
      timeline.evaluate((nav) => {
        const button = nav.querySelector("button")!;
        return Math.floor(
          nav.getBoundingClientRect().height / button.getBoundingClientRect().height,
        );
      });
    const checkWindow = async (index: number, size: number) => {
      await expect(active).toHaveAttribute("data-timeline-index", String(index));
      const start = Math.round((index * (53 - size)) / 52);
      await expect(timeline.getByRole("button")).toHaveCount(size);
      await expect(marks.first()).toHaveAttribute("data-timeline-index", String(start));
      await expect(marks.last()).toHaveAttribute("data-timeline-index", String(start + size - 1));
    };
    const capture = (name: string) =>
      chat.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
    await expect(active).toBeVisible();
    const tall = await capacity();
    expect(tall).toBeGreaterThan(25);
    expect(tall).toBeLessThan(53);
    await checkWindow(52, tall);
    await expect(timeline).toHaveText("");
    await expect(active).toHaveAccessibleName("Topic: Shortcut hints");
    await expect(transcript.getByRole("heading", { name: "Shortcut hints" })).toBeInViewport();
    const expectBottom = () =>
      expect
        .poll(() => transcript.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeLessThan(1);
    await expectBottom();
    await capture("topic-bottom");
    await mark(25).click();
    await checkWindow(25, tall);
    await expect(
      transcript.getByRole("heading", { name: "Workspace review 22", exact: true }),
    ).toBeInViewport();
    await page.setViewportSize({ width: 1440, height: 600 });
    await expect.poll(capacity).toBeLessThan(25);
    const small = await capacity();
    await checkWindow(25, small);
    await mark(24).press("Enter");
    await checkWindow(24, small);
    await expect(mark(24)).toBeFocused();
    await mark(25).press("Enter");
    await checkWindow(25, small);
    await mark(25).blur();
    await mark(26).hover();
    await expect(timeline.locator('[data-slot="timeline-label"]:visible')).toHaveCount(1);
    await capture("middle");
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await checkWindow(0, small);
    await capture("top");
    // A historical owner can be outside the loaded open list. It keeps
    // its identity, but offers neither task edits nor duplicate conversion.
    await expect(mark(4)).toHaveAccessibleName("To-do: Workspace review 1");
    await mark(4).click();
    const historical = transcript
      .locator('[data-slot="task-section-header"]')
      .filter({ hasText: "Workspace review 1" });
    await expect(historical).toBeInViewport();
    await expect(historical.getByRole("button", { name: "Make to-do" })).toHaveCount(0);
    await expect(historical.locator('[aria-label^="Show in To-do:"]')).toHaveCount(0);
    await expect(mark(5)).toHaveAccessibleName("To-do: Discuss the next milestone");
    await mark(5).click();
    await expect(
      transcript.getByRole("heading", { name: "Workspace review 2", exact: true }),
    ).toBeInViewport();
    await expect(
      transcript.getByRole("button", { name: "Show in To-do: Discuss the next milestone" }),
    ).toBeInViewport();
    const reopen = transcript.getByRole("button", { name: "Reopen: Discuss the next milestone" });
    await reopen.hover();
    await capture("archived-heading");
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await checkWindow(52, small);
    await page.mouse.move(400, 40);
    const topicHeader = transcript
      .locator('[data-slot="topic-section-header"]')
      .filter({ hasText: "Shortcut hints" });
    await expect(topicHeader).toBeInViewport();
    await expect(topicHeader.getByRole("checkbox")).toHaveCount(0);
    await topicHeader.getByRole("button", { name: "Make to-do" }).click();
    await expect(active).toHaveAccessibleName("To-do: Shortcut hints");
    const task = transcript.getByRole("button", { name: "Show in To-do: Shortcut hints" });
    await expect(task).toBeInViewport();
    await expect(topicHeader).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1050 });
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(task).toBeInViewport();
    await expectBottom();
    await capture("todo-bottom");
    await task.click();
    await page
      .getByRole("complementary", { name: "Workspace" })
      .getByRole("button", { name: "Shortcut hints", exact: true })
      .click();
    await expect(timeline).toHaveCount(0);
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

test("cold Project Chat navigates indexed sections without loading intervening messages", async ({}, info) => {
  await withTimeline(
    true,
    async (firstPage, restart) => {
      const scenario = findVisualCaptureScenario("chat-topic-timeline-paged")!;
      await scenario.prepare(firstPage, "default");
      await expect(firstPage.getByRole("navigation", { name: "Transcript timeline" }).last())
        .toHaveAttribute("data-timeline-count", "545", { timeout: 15_000 })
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
      await scenario.prepare(page, "default");
      const chat = page.locator('[data-slot="chat"]').last();
      const transcript = chat.getByRole("region", { name: "Conversation" });
      const timeline = chat.getByRole("navigation", { name: "Transcript timeline" });
      const mark = (index: number) => timeline.locator(`[data-timeline-index="${index}"]`);
      const ticks = timeline.locator("[data-timeline-mark]");
      const count = async () =>
        Number(await transcript.getAttribute("data-transcript-loaded-parts"));
      await expect(timeline).toHaveAttribute("data-timeline-count", "545");
      // The final turn alone exceeds the recent page. Its original question
      // and every indexed boundary are off-page; the continuation isn't a stop.
      await expect(
        transcript.getByText("Final turn continuation 231", { exact: true }),
      ).toBeInViewport();
      await expect(transcript.getByText("What about touch screens?", { exact: true })).toHaveCount(
        0,
      );
      await expect(mark(544)).toHaveAccessibleName("Topic: Shortcut hints");
      await expect(mark(544)).toHaveAttribute("aria-current", "location");
      const initial = await count();
      expect(initial).toBeLessThanOrEqual(202);
      await chat.screenshot({
        path: info.outputPath("reply-only-page-after-restart.png"),
        animations: "disabled",
      });
      // Browse section metadata, leaving the recent message window intact.
      await ticks.last().press("Home");
      for (const [index, name] of [
        [0, "To-do: Name the Workspace toggle"],
        [1, "To-do: Restore focus when Workspace closes"],
        [2, "Topic: Release note timing"],
        [3, "To-do: Name the Workspace toggle"],
      ] as const)
        await expect(mark(index)).toHaveAccessibleName(name);
      expect(await count()).toBe(initial);
      await expect(
        transcript.getByText("When should we publish the release notes?", { exact: true }),
      ).toHaveCount(0);
      await mark(2).press("Enter");
      await expect(mark(2)).toBeFocused();
      await expect(mark(2)).toHaveAttribute("aria-current", "location");
      await expect(
        transcript.getByRole("heading", { name: "Release note timing" }),
      ).toBeInViewport();
      await expect(
        transcript.getByText("When should we publish the release notes?", { exact: true }),
      ).toBeInViewport();
      // This input is the last record of the first index batch. The reply
      // and another 127 continuations start in the next batch.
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
      const older = await count();
      expect(older).toBeLessThanOrEqual(202);
      const newer = transcript.getByRole("button", { name: "Load newer messages" });
      await newer.click();
      await expect.poll(count).toBe(older + 64);
      await newer.scrollIntoViewIfNeeded();
      await expect(
        transcript.getByText("Cross-boundary context 127", { exact: true }),
      ).toBeInViewport();
      // Show both nearby A occurrences are independently addressable.
      await mark(3).click();
      await expect(transcript.getByRole("heading", { name: "Workspace tooltip" })).toBeInViewport();
      await mark(3).press("Home");
      await mark(0).click();
      await expect(
        transcript.getByRole("heading", { name: "Workspace toggle copy" }),
      ).toBeInViewport();
      await mark(2).click();
      await mark(2).hover();
      await chat.screenshot({
        path: info.outputPath("older-stop-after-cold-restart.png"),
        animations: "disabled",
      });
      // Historical attribution changes update the same indexed occurrence in place.
      await transcript.getByRole("button", { name: "Make to-do" }).click();
      await expect(mark(2)).toHaveAccessibleName("To-do: Release note timing");
      await expect(timeline).toHaveAttribute("data-timeline-count", "545");
      await mark(2).press("End");
      await mark(544).click();
      await expect(
        transcript.getByText("How should we describe the shortcut?", { exact: true }),
      ).toBeInViewport();
      await chat.locator("[data-chat-scroll-to-bottom]").click();
      await expect(
        transcript.getByText("Final turn continuation 231", { exact: true }),
      ).toBeInViewport();
      expect(await count()).toBe(initial);
      await chat.screenshot({
        path: info.outputPath("latest-stop-after-return.png"),
        animations: "disabled",
      });
      // Navigate into a different old window, then page from its own earlier
      // cursor and exercise keyboard message selection inside that window.
      await mark(544).press("Home");
      for (let i = 0; i < 5; i++) await ticks.first().press("PageDown");
      const middle = Number(await ticks.first().getAttribute("data-timeline-index"));
      await mark(middle).click();
      await expect(mark(middle)).toHaveAttribute("aria-current", "location");
      const middleParts = await count();
      expect(middleParts).toBeLessThanOrEqual(202);
      await transcript.press("ArrowUp");
      await expect(
        transcript.locator('[data-slot="transcript-item"][aria-current="true"]'),
      ).toBeInViewport();
      await transcript.press("Escape");
      await transcript.evaluate((element) => {
        element.scrollTop = 0;
      });
      await transcript.hover({ position: { x: 80, y: 110 } });
      await page.mouse.wheel(0, -150);
      await expect.poll(count).toBeGreaterThan(middleParts);
      expect(await count()).toBeLessThanOrEqual(middleParts + 202);
      await chat.locator("[data-chat-scroll-to-bottom]").click();
      await expect(transcript.getByRole("heading", { name: "Shortcut hints" })).toBeInViewport();
      expect(await count()).toBe(initial);
      console.log(
        `Cold Project Chat: 545 stops / 1,452 text messages; loaded ${initial} recent and ${older} on the boundary jump; one newer read added 64.`,
      );
    },
    true,
  );
});

async function withTimeline(
  longHistory: boolean,
  run: (page: Page, restart: () => Promise<Page>) => Promise<void>,
  paged = false,
) {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-topic-timeline-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = findVisualCaptureScenario(
    paged
      ? "chat-topic-timeline-paged"
      : longHistory
        ? "chat-topic-timeline-long"
        : "chat-topic-timeline",
  )!;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await scenario.seed(paths, longHistory ? "light" : "dark");
    const restart = async () => {
      await app?.close();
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
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1050 });
      return page;
    };
    await run(await restart(), restart);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
}
