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
    await expect(marks).toHaveCount(3);
    const first = marks.nth(0);
    const linked = marks.nth(1);
    const last = marks.nth(2);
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
      ]);
    await expect(linked).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const colors = await lines.evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).backgroundColor),
    );
    expect(colors[0]).toBe(colors[2]);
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
    await transcript
      .getByRole("button", { name: "Focus to-do: Restore focus when Workspace closes" })
      .click();
    await expect(timeline).toHaveCount(0);
    await page.getByRole("button", { name: "Clear to-do focus", exact: true }).click();
    await expect(marks).toHaveCount(3);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    // Leave the dynamic project sidebar; it intentionally overlays this gutter on hover.
    await page.mouse.move(360, 100);
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await expect(timeline).toHaveCount(0);
  });
});

test("timeline follows passages across pages but lets the reader browse", async ({}, info) => {
  await withTimeline(true, async (page) => {
    const timeline = page.getByRole("navigation", { name: "Transcript timeline" }).last();
    const transcript = page
      .locator('[data-slot="chat"]')
      .last()
      .getByRole("region", { name: "Conversation" });
    await findVisualCaptureScenario("chat-topic-timeline-paged")!.prepare(page, "default");
    const active = timeline.locator('[aria-current="location"]');
    await expect(timeline.getByText("2/2")).toBeVisible();
    await expect(active).toHaveCount(1);
    await timeline.getByRole("button", { name: "Earlier timeline marks" }).click();
    await expect(timeline.getByText("1/2")).toBeVisible();
    await expect(active).toHaveCount(0);
    const first = timeline.locator("[data-timeline-mark]").first();
    await first.click();
    await expect(first).toHaveAttribute("aria-current", "location");
    await expect(timeline.getByText("1/2")).toBeVisible();
    await transcript.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(timeline.getByText("2/2")).toBeVisible();
    await expect(active).toHaveCount(1);
    await timeline.locator("[data-timeline-mark]").first().hover();
    await expect(timeline.locator('[data-slot="timeline-label"]:visible')).toHaveCount(1);
    await page
      .locator('[data-slot="chat"]')
      .last()
      .screenshot({ path: info.outputPath("paged.png"), animations: "disabled" });
  });
});

async function withTimeline(paged: boolean, run: (page: Page) => Promise<void>) {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-topic-timeline-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = findVisualCaptureScenario(
    paged ? "chat-topic-timeline-paged" : "chat-topic-timeline",
  )!;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await scenario.seed(paths, paged ? "light" : "dark");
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
    await run(page);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
}
