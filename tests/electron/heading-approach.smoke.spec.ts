import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");

/**
 * Scrolls until the heading's own place in the list is this far below the transcript's top, or
 * as far as it goes. Returns where it is.
 */
async function place(heading: Locator, below: number) {
  await expect(heading).toHaveCount(1);
  let top = 0;
  await expect(async () => {
    top = await heading.evaluate(async (label, below) => {
      const scroller = label.closest(".transcript")!;
      // The list's container: docking moves the heading in it, and pinning makes it sticky.
      const container = label.closest("[data-transcript-section-anchor-id]")!.parentElement!;
      const nextFrame = () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => {
            // Run a task after layout without skipping a painted frame.
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = () => {
              port1.close();
              port2.close();
              done();
            };
            port2.postMessage(null);
          }),
        );
      while (container.style.position === "sticky" && scroller.scrollTop > 0) {
        scroller.scrollTop -= 100;
        await nextFrame();
        await nextFrame();
      }
      const top = () =>
        container.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += top() - below;
      await nextFrame();
      await nextFrame();
      return scroller.scrollTop > 0 ? top() : Math.min(top(), below);
    }, below);
    const atStart = await heading.evaluate(
      (label) => label.closest(".transcript")!.scrollTop === 0,
    );
    if (!atStart) expect(Math.abs(top - below)).toBeLessThanOrEqual(1);
  }).toPass();
  return top;
}

/**
 * Scrolls a heading this far below the top until it is pinned, then back, in small steps.
 * Returns every position where the project name and the heading's icon or title overlap, on any
 * frame, and every resting position where the title is beside the name but not in line with it.
 */
function stepThroughApproach(heading: Locator, from: number) {
  return heading.evaluate(async (label, from) => {
    const scroller = label.closest<HTMLElement>(".transcript")!;
    const identity = label
      .closest('[data-slot="chat"]')!
      .querySelector<HTMLElement>('[data-slot="chat-identity"]')!;
    // After the frame's own layout and resize observers, so that this reads what was painted.
    const nextFrame = () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => {
          // Run a task after layout without skipping a painted frame.
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => {
            port1.close();
            port2.close();
            done();
          };
          port2.postMessage(null);
        }),
      );
    const problems: string[] = [];
    let frames = 0;
    let below = 0;
    let inRow = 0;
    const check = (at: string, resting: boolean) => {
      frames++;
      const name = {
        top: identity.getBoundingClientRect().top,
        bottom: identity.getBoundingClientRect().bottom,
        right: Math.max(
          ...[...identity.children].map((child) => child.getBoundingClientRect().right),
        ),
      };
      const icon = label.querySelector("button, span")!.getBoundingClientRect();
      const title = label
        .querySelector("h3, button[aria-label^='Focus'] > span")!
        .getBoundingClientRect();
      for (const [part, box] of [
        ["icon", icon],
        ["title", title],
      ] as const) {
        const beside = box.top < name.bottom - 0.5 && box.bottom > name.top + 0.5;
        if (beside && box.left < name.right - 0.5)
          problems.push(`${at}: ${part} ${Math.round(name.right - box.left)}px under the name`);
        const offset = (box.top + box.bottom - name.top - name.bottom) / 2;
        if (resting && beside && Math.abs(offset) > 1)
          problems.push(`${at}: ${part} ${offset.toFixed(1)}px out of line with the name`);
      }
      if (title.width < 20) problems.push(`${at}: title is only ${title.width}px wide`);
      if (resting && icon.top >= name.bottom) {
        below++;
        const indent = icon.left - identity.getBoundingClientRect().left;
        if (indent > 5) problems.push(`${at}: still indented ${Math.round(indent)}px`);
      }
      if (resting && icon.left >= name.right - 0.5 && icon.top < name.bottom) inRow++;
    };
    const settle = async (at: string) => {
      await nextFrame();
      check(at, false);
      await nextFrame();
      check(at, false);
      while (
        scroller
          .closest('[data-slot="chat"]')!
          .getAnimations({ subtree: true })
          .some(
            (animation) => animation instanceof CSSTransition && animation.playState === "running",
          )
      ) {
        await nextFrame();
        check(at, false);
      }
      check(at, true);
    };
    const start = scroller.scrollTop;
    const range = from + 20;
    for (const direction of [1, -1])
      for (let moved = 0; moved <= range; moved += 2) {
        const offset = direction > 0 ? moved : range - moved;
        scroller.scrollTop = start + offset;
        await settle(`${direction > 0 ? "down" : "up"} ${from - offset}`);
      }
    // A fast scroll skips the approach in one frame.
    for (const offset of [range, 0, from - 20, 10, range]) {
      scroller.scrollTop = start + offset;
      await settle(`jump ${from - offset}`);
    }
    return { problems, frames, below, inRow };
  }, from);
}

async function expectClearApproach(heading: Locator) {
  const from = await place(heading, 80);
  const { problems, frames, below, inRow } = await stepThroughApproach(heading, from);
  expect.soft(problems.slice(0, 12), `${problems.length} problems`).toEqual([]);
  expect(frames).toBeGreaterThan(100);
  // It really went from one resting place to the other, in both directions.
  expect(below).toBeGreaterThan(4);
  expect(inRow).toBeGreaterThan(20);
}

for (const theme of ["dark", "light"] as const)
  test(`the project name never covers an approaching heading (${theme})`, async () => {
    test.setTimeout(180_000);
    const root = await mkdtemp(join(tmpdir(), "cake-heading-approach-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    const scenario = findVisualCaptureScenario("project-chat-sticky-task-headings")!;
    await scenario.seed(paths, theme);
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
      const resize = (width: number) =>
        app.evaluate(
          ({ BrowserWindow }, width) =>
            BrowserWindow.getAllWindows()[0]?.setContentSize(width, 1000),
          width,
        );
      await resize(1440);
      const page = await app.firstWindow();
      await scenario.prepare(page, "default");
      const transcript = page.locator(".transcript").last();
      const label = (title: RegExp) =>
        transcript
          .locator('[data-slot="task-section-label"], [data-slot="conversation-section-label"]')
          .filter({ hasText: title });
      const reach = async (target: Locator) => {
        for (let step = 0; step < 100 && !(await target.count()); step++) {
          await transcript.evaluate(async (element) => {
            element.scrollTop += 350;
            // The list mounts the rows of the new position by the second frame.
            for (let frame = 0; frame < 2; frame++)
              await new Promise((resolve) => requestAnimationFrame(resolve));
          });
        }
        await expect(target).toHaveCount(1);
      };
      // The list can keep the to-do's later section mounted too.
      const first = transcript.locator(
        '[data-slot="task-section-header"][data-transcript-item-index="0"] [data-slot="task-section-label"]',
      );
      const long = label(/Improve project navigation/);
      const topic = label(/Release checklist/);

      // No heading is pinned before the first one; it replaces the header's own surface.
      await expectClearApproach(first);
      // This one pushes out the first, and its title is longer than the row.
      await reach(long);
      await expectClearApproach(long);
      await reach(topic);
      await expect(topic.getByRole("button", { name: "Make to-do" })).toBeVisible();
      await expectClearApproach(topic);

      await resize(900);
      await expectClearApproach(topic);
      await transcript.evaluate((element) => {
        element.scrollTop = 0;
      });
      await reach(long);
      await expectClearApproach(long);

      // Collapsed sections stack with only a small gap between their headings.
      const fold = (heading: Locator) =>
        heading.locator('[data-slot="task-section-disclosure"]').evaluate((button) => {
          (button as HTMLButtonElement).click();
        });
      const folded = '[data-slot="task-section-disclosure"][aria-expanded="false"]';
      await fold(long);
      await transcript.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect(first).toHaveCount(1);
      await fold(first);
      await expect(first.locator(folded)).toHaveCount(1);
      await expect(long.locator(folded)).toHaveCount(1);
      await expectClearApproach(first);
      await expectClearApproach(long);

      // Phone controls are finger-sized, so the headings there are taller.
      await page.evaluate(() => {
        document.documentElement.dataset.host = "browser";
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('[data-slot="shell-workspace-toggle"]').click();
      await expect(
        page.getByRole("complementary", { name: "Workspace", exact: true }),
      ).toBeHidden();
      await expectClearApproach(long);
      await expectClearApproach(first);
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
