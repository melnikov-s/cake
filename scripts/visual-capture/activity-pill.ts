import { chromium, expect, type Page } from "@playwright/test";
import { buildRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

const places = [
  "both",
  "sessions",
  "both-voice",
  "both-suggestion",
  "both-attention",
  "none-idle-attention",
  "both-queued",
  "idle-waiting",
  "both-waiting",
  "both-draft",
  "none-idle",
  "many",
  "many-waiting",
  "many-changes",
];

/** What the reader looks at, to compare before and after a change of the pill. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const top = (selector: string) =>
      [...document.querySelectorAll(selector)].map((element) =>
        Math.round(element.getBoundingClientRect().top),
      );
    return { box: top("form"), messages: top('[data-slot="transcript-item"]') };
  });

/** What the pill covers at the end of the conversation. */
const covered = (page: Page) =>
  page.evaluate(() => {
    const pill = document
      .querySelector('[data-slot="activity-pill"] [aria-expanded]')!
      .getBoundingClientRect();
    return [
      ...document.querySelectorAll(
        '[data-slot="transcript-item"] :is(p, button), [data-slot="loading-state"]',
      ),
    ]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.bottom > pill.top &&
          box.top < pill.bottom &&
          box.right > pill.left &&
          box.left < pill.right
        );
      })
      .map((element) => element.getAttribute("aria-label") ?? element.textContent);
  });

/** Buttons of the message box that stand on each other. */
const overlapping = (page: Page) =>
  page.evaluate(() => {
    // A narrow toolbar scrolls its left part, which hides what does not fit.
    const shown = (button: Element) => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      const part = button.closest('[data-slot="composer-toolbar"] > *')!.getBoundingClientRect();
      return { left: Math.max(left, part.left), right: Math.min(right, part.right), top, bottom };
    };
    const buttons = [...document.querySelectorAll('[data-slot="composer-toolbar"] button')]
      .filter((button) => button.checkVisibility())
      .map((button) => ({ button, box: shown(button) }));
    return buttons.flatMap(({ box, button }, index) =>
      buttons
        .slice(index + 1)
        .filter(
          ({ box: other }) =>
            Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
            Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1,
        )
        .map((other) => `${button.ariaLabel} and ${other.button.ariaLabel}`),
    );
  });

/** Every distance around the message box and between the pills, from the bottom up. */
const gaps = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    const pane = box('[data-slot="chat"]')!;
    const form = box('[data-slot="composer-dock"] form')!;
    const next = box('[data-slot="composer-dock"] :has(> [data-slot="next-todo"])');
    const pill = box('[data-slot="activity-pill"] [aria-expanded]');
    return {
      left: form.left - pane.left,
      right: pane.right - form.right,
      bottom: pane.bottom - form.bottom,
      ...(next && { nextAboveBox: form.top - next.bottom }),
      ...(pill && { pillAbove: (next ?? form).top - pill.bottom }),
    };
  });

/** A list that scrolls shows half of its last row, and holds its rows while others come and go. */
async function checkScrolling(page: Page) {
  const list = page.locator('[data-slot="working-rows"]');
  const rows = list.getByRole("button");
  const top = (name: string) =>
    rows.filter({ hasText: name }).evaluate((row) => Math.round(row.getBoundingClientRect().top));
  const publish = (change: { finish?: string[]; start?: string }) =>
    page.evaluate(
      (change) => Reflect.get(globalThis, "activityPill").publishSessions(change),
      change,
    );
  const { shown, scrolls } = await list.evaluate((element) => ({
    shown: element.clientHeight / element.firstElementChild!.getBoundingClientRect().height,
    scrolls: element.scrollHeight > element.clientHeight,
  }));
  console.log(`rows shown ${shown}`);
  expect(scrolls).toBe(true);
  expect(shown % 1).toBeCloseTo(0.5, 1);
  await list.evaluate((element) => element.scrollTo({ top: element.scrollHeight / 2 }));
  const reading = await rows.evaluateAll((buttons) => {
    const box = buttons[0]!.parentElement!.getBoundingClientRect();
    return buttons.find((button) => button.getBoundingClientRect().top >= box.top)!.textContent!;
  });
  const before = await top(reading);
  await publish({ start: "Started while you read" });
  await expect(rows.first()).toContainText("Started while you read");
  expect(await top(reading)).toBe(before);
  await publish({ finish: ["Show the plan usage by project", "Load the order history in pages"] });
  await expect(rows.filter({ hasText: "Load the order history" })).toHaveCount(0);
  expect(await top(reading)).toBe(before);

  // The arrows go through every row, and bring each one into view.
  const focused = page.locator(":focus");
  const names = await rows.allTextContents();
  await rows.first().focus();
  for (const name of names) {
    await expect(focused).toHaveText(name);
    await expect(focused).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowDown");
  }
  for (const name of names.toReversed()) {
    await expect(focused).toHaveText(name);
    await page.keyboard.press("ArrowUp");
  }
  await rows.filter({ hasText: names[5]! }).focus();
  await publish({ finish: [names[5]!] });
  await expect(focused).toHaveText(names[6]!);
  await list.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
}

/** The pill above the message box. Made-up updates hold every combination still. */
export function createActivityPillScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "activity-pill",
    description: "What works and waits, as the pill above the message box and as its open list",
    states: places.flatMap((place) =>
      ["", "-open", "-touch", "-touch-open"].map((suffix) => `${place}${suffix}`),
    ),
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("activity-pill", paths.userData, theme);
      return close;
    },
    async prepare(page, state) {
      const touch = state.includes("-touch");
      const browser = await chromium.launch({
        channel: "chromium-headless-shell",
        args: ["--allow-file-access-from-files"],
      });
      try {
        const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        view = await browser.newPage({ viewport, hasTouch: touch });
        view.setDefaultTimeout(20_000);
        view.on("pageerror", (error) => console.error(error));
        await view.goto(`${url}&shows=${state}`);
        const pill = view.locator('[data-slot="activity-pill"] [aria-expanded]');
        await expect(pill).toHaveCount(state.startsWith("none") ? 0 : 1);
        await view.waitForFunction(() => document.fonts.status === "loaded");
        await expect(view.getByRole("button", { name: "Message options" })).toHaveCount(0);
        if (state.startsWith("both")) {
          const before = await layout(view);
          const publish = (names: string[], revision: number) =>
            view.evaluate(
              ([names, revision]) =>
                Reflect.get(globalThis, "activityPill").publishWorkers(names, revision),
              [names, revision] as const,
            );
          await publish(["One", "Two", "Three"], 2);
          await expect(pill).toHaveAttribute("aria-label", /^5 working/);
          expect(await layout(view)).toEqual(before);
          await publish(["Find every caller of the price lookup"], 3);
        }
        if (state.includes("voice")) {
          await view.getByRole("button", { name: "Enter voice mode" }).click();
          await expect(view.getByRole("button", { name: "Clear what you said" })).toBeVisible();
        }
        expect(await overlapping(view)).toEqual([]);
        const field = (await view.getByRole("combobox").first().boundingBox())!;
        // Three lines and the space around them, or the five of the draft.
        expect(field.height).toBe(state.includes("draft") ? 136 : 88);
        const measured = await gaps(view);
        console.log(`gaps ${JSON.stringify(measured)}`);
        const side = viewport.width <= 620 ? 12 : 24;
        const margins: Record<string, number> = { left: side, right: side, bottom: 12 };
        for (const [name, gap] of Object.entries(measured))
          expect(gap, name).toBeCloseTo(margins[name] ?? 8, 0);
        if (!state.startsWith("none")) expect(await covered(view)).toEqual([]);
        if (state.endsWith("-open")) {
          const closed = await layout(view);
          await (touch ? pill.tap() : pill.click());
          await expect(view.getByRole("region", { name: "Background activity" })).toBeInViewport({
            ratio: 1,
          });
          expect(await layout(view)).toEqual(closed);
          if (state.includes("changes")) await checkScrolling(view);
        }
      } catch (error) {
        await view.screenshot({ path: ".visual-captures/activity-pill-failed.png" });
        await browser.close();
        throw error;
      }
      return () => browser.close();
    },
    region: () => view.locator("body"),
  };
}
