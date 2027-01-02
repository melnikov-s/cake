import { existsSync } from "node:fs";
import { devices, expect as browserExpect, webkit, type Page } from "@playwright/test";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { compileInlineWidget } from "../../src/services/widgets/inline-widget-service";
import { WidgetBrowserOutputs } from "../../src/services/widgets/WidgetBrowserOutputs";
import { browserRail, phoneLayoutProblems, viewTabs } from "./fixtures/browser-navigation";
import { remoteBrowser } from "./fixtures/remote-browser";

const { defaultBrowserType: _tablet, ...tablet } = devices["iPad Pro 11"];
const { defaultBrowserType: _phone, ...phone } = devices["iPhone 15"];
const upright = { width: 834, height: 1194 };
const sideways = { width: 1194, height: 834 };
const shots = ".visual-captures/portrait-tabs";

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
const tab = (page: Page, name: RegExp) => viewTabs(page).getByRole("button", { name });
const panel = (page: Page) => page.getByRole("complementary", { name: "Workspace", exact: true });
const composer = (page: Page) => page.locator('[data-slot="composer-dock"] textarea').first();
const shown = (page: Page, name: RegExp) =>
  browserExpect(tab(page, name)).toHaveAttribute("aria-pressed", "true");

/** The message at the top of the reading area, and where it is. */
const reading = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".transcript")!;
    const top = scroller.getBoundingClientRect().top + 90;
    const message = [...scroller.querySelectorAll("p")].find(
      (element) => element.getBoundingClientRect().top >= top,
    )!;
    return { text: message.textContent, top: message.getBoundingClientRect().top };
  });
/** Scrolls up as a finger would, until nothing moves by itself. */
async function readEarlier(page: Page) {
  await page.evaluate(() => {
    const scroller = document.querySelector(".transcript")!;
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1500, bubbles: true }));
    scroller.scrollTop -= 1500;
  });
  let last = "";
  await browserExpect
    .poll(async () => {
      const now = JSON.stringify(await reading(page));
      const still = now === last;
      last = now;
      return still;
    })
    .toBe(true);
}

/**
 * Every tab and button of the bar is a target of 44px inside the screen that nothing covers. Tabs
 * that don't fit can be scrolled to.
 */
async function expectTappableBar(page: Page) {
  const buttons = page.locator(
    '[data-slot="workspace-native-header"] button:not([inert] *), [data-slot="shell-navigation-toggle"]',
  );
  const problems = await buttons.evaluateAll((elements) =>
    elements.flatMap((element) => {
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      const covered = [left + 1, right - 1].some(
        (x) => !element.contains(document.elementFromPoint(x, (top + bottom) / 2)),
      );
      return width >= 44 && height >= 44 && left >= 0 && right <= innerWidth && !covered
        ? []
        : [`${element.getAttribute("aria-label") ?? element.textContent}: ${left} to ${right}`];
    }),
  );
  expect(problems).toEqual([]);
  return {
    count: await buttons.count(),
    fits: await viewTabs(page).evaluate((row) => row.scrollWidth <= row.clientWidth),
  };
}

const chatRow = (page: Page) =>
  page.locator('[data-slot="chat-header"], [data-slot="selection-bar"]');
/** Terminal and side chats end the row that names the chat, whole and tappable however long the name is. */
async function expectChatTools(page: Page) {
  const bar = page.locator('[data-slot="workspace-native-header"]');
  await browserExpect(bar.getByRole("button", { name: /^(?:Terminal|Side chats)/ })).toHaveCount(0);
  const buttons = chatRow(page).locator('[data-slot="chat-actions"]').getByRole("button");
  await browserExpect(buttons.nth(-2)).toHaveAccessibleName("Terminal");
  await browserExpect(buttons.last()).toHaveAccessibleName(/^Side chats/);
  const width = page.viewportSize()!.width;
  let end = 0;
  for (const target of await buttons.all()) {
    const box = (await target.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(end);
    end = box.x + box.width;
    // Fails if the name covers it.
    await target.tap({ trial: true });
  }
  expect(end).toBeLessThanOrEqual(width);
  expect(width - end).toBeLessThan(20);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
}
/** Opens and closes both from the chat's row. */
async function useChatTools(page: Page) {
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  await chatRow(page).getByRole("button", { name: "Terminal", exact: true }).tap();
  await browserExpect(terminal).toBeVisible();
  // It drops down over the row.
  await terminal.getByRole("button", { name: "Hide terminal", exact: true }).tap();
  await browserExpect(terminal).toHaveCount(0);
  await chatRow(page)
    .getByRole("button", { name: /^Side chats/ })
    .tap();
  await page.getByRole("button", { name: "New side chat", exact: true }).tap();
  const close = page.getByRole("button", { name: "Close side chat", exact: true });
  await browserExpect(close).toBeVisible();
  await close.tap();
  await browserExpect(close).toHaveCount(0);
}

type Cake = Effect.Success<ReturnType<typeof remoteBrowser>>;
const counter = `<button onclick="this.textContent = Number(this.textContent) + 1">0</button>`;
/** Links a widget to the Project Chat, as an agent does. */
async function publishCounter({ request, projectChatId, project }: Cake) {
  const compiled = await compileInlineWidget("html", counter, "artifact");
  const lineageId = decodeArtifactLineageId("counter");
  await request(
    Effect.gen(function* () {
      const browser = yield* Effect.flatMap(WidgetBrowserOutputs, (outputs) =>
        outputs.retain(compiled),
      );
      yield* Effect.flatMap(ArtifactStorage, (storage) =>
        storage.publishWithLink(
          {
            lineageId,
            expectedLatestRevision: 0,
            workingDirectory: project,
            snapshot: {
              protocol: "cake.artifact/v1",
              id: "counter",
              sessionId: projectChatId,
              revision: 1,
              kind: "widget",
              title: "Counter",
              payload: {
                language: "html",
                source: counter,
                browser,
                brief: "Fixture",
                generationSessionId: "generated",
              },
              fallback: { markdown: "Counter" },
              interaction: { mode: "present" },
            },
          },
          {
            lineageId,
            target: { type: "session", sessionId: projectChatId },
            selection: { mode: "follow-latest" },
            createdAt: new Date(0).toISOString(),
          },
        ),
      );
    }),
  );
}

const longName = "with a name that is much longer than a phone is wide, whatever else its row has";
const inSafari = (device: typeof phone, use: (page: Page, cake: Cake) => Promise<void>) => () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const cake = yield* remoteBrowser({
        engine: "webkit",
        todoTitle: (index) => `To-do ${index}${index === 25 ? ` ${longName}` : ""}`,
      });
      yield* Effect.promise(async () => {
        const page = await cake.open(device);
        await browserExpect(composer(page)).toBeVisible();
        await (
          await browserRail(page, { tap: true })
        )
          .getByRole("button", { name: "Open Project Chat for Project", exact: true })
          .tap();
        await browserExpect(page.getByText("Earlier answer 299")).toBeVisible();
        await use(page, cake).catch(async (error: unknown) => {
          await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
          throw error;
        });
      });
    }).pipe(Effect.scoped),
  );

describe.skipIf(!existsSync(webkit.executablePath()))("tabs on an upright touch screen", () => {
  it(
    "keeps the message, the reading position and a widget through tabs and turns of an iPad",
    inSafari({ ...tablet, viewport: upright }, async (page, cake) => {
      await publishCounter(cake);
      await shown(page, /^Chat/);
      await browserExpect(panel(page)).toHaveCount(0);
      await browserExpect(page.locator('[data-slot="shell-workspace-toggle"]')).toHaveCount(0);
      // Only the menu and the tabs.
      const bar = await expectTappableBar(page);
      expect(bar.count).toBe((await viewTabs(page).getByRole("button").count()) + 1);
      expect(bar.fits).toBe(true);
      await expectChatTools(page);
      await useChatTools(page);
      // The project is named in the chat's own row, in line with the current to-do.
      await browserExpect(
        page
          .locator('[data-slot="chat-header"]')
          .getByRole("navigation", { name: "Conversation identity" }),
      ).toContainText("Project");

      await composer(page).fill("Half a thought");
      await readEarlier(page);
      const before = await reading(page);

      await tab(page, /^Widgets$/).tap();
      await panel(page)
        .getByRole("button", { name: /^Counter/ })
        .first()
        .tap();
      const count = page
        .locator('[data-slot="widget-tab-host"] iframe[title="Counter"]')
        .contentFrame()
        .getByRole("button");
      await count.tap();
      await count.tap();
      await browserExpect(count).toHaveText("2");

      for (const name of [/^To-dos/, /^Project Sessions/]) {
        await tab(page, name).tap();
        await shown(page, name);
        const box = (await panel(page).boundingBox())!;
        expect([box.x, box.width]).toEqual([0, upright.width]);
        expect(box.y + box.height).toBe(upright.height);
      }
      await tab(page, /^Chat/).tap();
      await browserExpect(composer(page)).toHaveValue("Half a thought");
      await browserExpect.poll(() => reading(page)).toEqual(before);

      await tab(page, /^Widgets$/).tap();
      await browserExpect(count).toHaveText("2");
      await page.setViewportSize(sideways);
      await browserExpect(viewTabs(page)).toHaveCount(0);
      // The panel is beside the chat with the list that it had there.
      await browserExpect(panel(page).getByRole("button", { name: /^To-dos/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await browserExpect(composer(page)).toBeVisible();
      await browserExpect(composer(page)).toHaveValue("Half a thought");
      await browserExpect.poll(async () => (await reading(page)).text).toBe(before.text);
      await button(page, "Close Workspace").tap();
      await page.setViewportSize(upright);
      await shown(page, /^Widgets$/);
      await browserExpect(count).toHaveText("2");
      await tab(page, /^Chat/).tap();
      await browserExpect(composer(page)).toHaveValue("Half a thought");
      await browserExpect.poll(async () => (await reading(page)).text).toBe(before.text);
      await page.setViewportSize(sideways);
      await browserExpect(button(page, "Open Workspace")).toBeVisible();
      await browserExpect(panel(page)).toHaveCount(0);
    }),
    90_000,
  );

  it(
    "opens a to-do and a session from their tabs, and goes back",
    inSafari({ ...phone, viewport: { width: 390, height: 844 } }, async (page) => {
      expect((await expectTappableBar(page)).fits).toBe(true);
      await tab(page, /^To-dos/).tap();
      const todos = page.locator('[data-slot="todo-scroll-pane"]');
      const chosen = panel(page).getByRole("button", { name: `To-do 25 ${longName}`, exact: true });
      await browserExpect
        .poll(async () => {
          await todos.evaluate((element) => void (element.scrollTop += 300));
          return chosen.count();
        })
        .toBe(1);
      await chosen.scrollIntoViewIfNeeded();
      await tab(page, /^Chat/).tap();
      await browserExpect(panel(page)).toHaveCount(0);
      await tab(page, /^To-dos/).tap();
      await browserExpect(chosen).toBeInViewport();
      await chosen.tap();
      await shown(page, /^Chat/);
      const selection = page.locator('[data-slot="selection-bar"]');
      await browserExpect(selection).toContainText("To-do 25");
      await browserExpect(selection.getByRole("button", { name: /Project/ })).toBeVisible();
      await expectChatTools(page);
      await page.screenshot({ path: `${shots}/phone-to-do.png` });
      // The tab is the way back to the list, which starts with the current to-do.
      await tab(page, /^To-dos/).tap();
      await browserExpect(chosen).toBeInViewport();
      await tab(page, /^Chat/).tap();
      await selection.getByRole("button", { name: "All messages" }).tap();
      await browserExpect(selection).toHaveCount(0);

      await composer(page).fill("Question one");
      await button(page, "Send").tap();
      await browserExpect(page.getByText(/Done one\./).last()).toBeVisible();
      await tab(page, /^Project Sessions/).tap();
      await panel(page).getByRole("button", { name: "New session" }).first().tap();
      await shown(page, /^Chat/);
      await composer(page).fill(`Question two ${longName}`);
      await button(page, "Send").tap();
      await browserExpect(page.getByText(/Done two\./).last()).toBeVisible();
      const sessionId = await page
        .locator('[data-slot="workspace"]')
        .getAttribute("data-session-id");
      await page.getByRole("button", { name: /^Back to Project Chat/ }).tap();
      await browserExpect(page.getByText(/Done one\./).last()).toBeVisible();
      await tab(page, /^(?:My|Project) Sessions/)
        .first()
        .tap();
      await page.locator(`.session-item[data-session-id="${sessionId}"]`).first().tap();
      await shown(page, /^Chat/);
      await browserExpect(page.getByText(/Done two\./).last()).toBeVisible();
      await expectTappableBar(page);
      await expectChatTools(page);
      await useChatTools(page);
      // The browser's own Back leaves a tab as it does any other page.
      await tab(page, /^To-dos/).tap();
      await browserExpect(panel(page)).toBeVisible();
      await page.goBack();
      await shown(page, /^Chat/);
      await browserExpect(page.getByText(/Done two\./).last()).toBeVisible();
    }),
    90_000,
  );

  it.each([
    ["iPad", tablet, upright, 700],
    ["phone", phone, { width: 390, height: 844 }, 380],
  ] as const)(
    "does not take the keyboard of an upright %s for a turn",
    (_name, device, viewport, height) =>
      inSafari({ ...device, viewport }, async (page) => {
        await composer(page).tap();
        await composer(page).fill("Half a thought");
        // Browsers that make the page lower, which then is wider than high.
        await page.setViewportSize({ width: viewport.width, height });
        await shown(page, /^Chat/);
        await browserExpect(panel(page)).toHaveCount(0);
        await browserExpect(composer(page)).toBeFocused();
        await browserExpect
          .poll(async () => {
            const box = await button(page, "Send").boundingBox();
            return box ? box.y + box.height : Infinity;
          })
          .toBeLessThanOrEqual(height);
        await page.screenshot({ path: `${shots}/keyboard-${viewport.width}.png` });
        await page.setViewportSize(viewport);
        await shown(page, /^Chat/);
        await browserExpect(composer(page)).toHaveValue("Half a thought");
      })(),
    60_000,
  );
});
