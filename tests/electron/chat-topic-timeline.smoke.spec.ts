import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");

test("Left ticks navigate shared transcripts without moving them on reveal", async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-topic-timeline-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = findVisualCaptureScenario("chat-topic-timeline")!;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await scenario.seed(paths, "dark");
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
    const timeline = page.getByRole("navigation", { name: "Transcript timeline" }).last();
    const chat = page.locator('[data-slot="chat"]').last();
    const transcript = chat.getByRole("region", { name: "Conversation" });
    // Ordinary Pi sessions share navigation and get one legacy opening title.
    await findVisualCaptureScenario("assistant-markdown-code")!.prepare(page, "default");
    await expect(
      timeline.getByRole("button", { name: "Topic: How should agents capture Cake UI changes?" }),
    ).toBeVisible();
    await scenario.prepare(page, "default");
    await expect(timeline.locator('[data-timeline-mark="topic"]')).toHaveCount(3);
    await expect(timeline.locator('[data-timeline-mark="tool"]')).toHaveCount(1);
    const first = timeline.getByRole("button", { name: "Topic: Workspace toggle copy" });
    const linked = timeline.getByRole("button", {
      name: "Topic: Keyboard focus after closing Workspace",
    });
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
        await timeline
          .getByRole("button", { name: "Assistant: Yes. The label works on either side." })
          .press("Tab");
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
    const dot = timeline.getByRole("button", {
      name: "You: When should we publish the release notes?",
    });
    await dot.click();
    await expect(
      transcript.locator('[data-slot="transcript-item"][aria-current="true"]'),
    ).toContainText("When should we publish");
    await todo.click();
    await expect(
      page
        .getByRole("complementary", { name: "Workspace", exact: true })
        .getByRole("button", { name: "Restore focus when Workspace closes", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    // Leave the dynamic project sidebar; it intentionally overlays this gutter on hover.
    await page.mouse.move(360, 100);
    await expect(first).toBeVisible();
    const earlier = timeline.getByRole("button", { name: "Earlier timeline marks" });
    const later = timeline.getByRole("button", { name: "Later timeline marks" });
    await later.focus();
    await expect(page.locator('[data-slot="project-rail"]')).toHaveAttribute(
      "data-expanded",
      "false",
    );
    await expect(earlier).toHaveAttribute("aria-disabled", "true");
    expect(await timeline.locator("[data-timeline-mark]").count()).toBeLessThanOrEqual(24);
    const globalPosition = await geometry();
    await later.press("Enter");
    await expect(earlier).toHaveAttribute("aria-disabled", "false");
    await expect(first).toHaveCount(0);
    expect(await geometry()).toEqual(globalPosition);
    await earlier.click();
    await first.click();
    await expect(
      transcript.getByRole("heading", { name: "Workspace toggle copy" }),
    ).toBeInViewport();
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
