import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { devices, expect as playwrightExpect, webkit, type Page } from "@playwright/test";
import { Effect } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { pencil } from "./fixtures/pencil";
import { remoteBrowser } from "./fixtures/remote-browser";

// Playwright's WebKit is the closest engine to Safari on an iPad, but it runs on the desktop: it
// has no pencil and no on-screen keyboard. These tests send the events that an iPad sends.
const engine = existsSync(webkit.executablePath()) ? "webkit" : "chromium";
const browserExpect = playwrightExpect.configure({ timeout: 15_000 });
const shots = ".visual-captures/ipad-hover";
const iPad = devices["iPad Pro 11 landscape"];
const mac = { viewport: { width: 1194, height: 834 } };
const longTitle = "Keep the reading position when a background report arrives";
const shortenedTitle =
  "Show the full text of a shortened title under an Apple Pencil, also in the lists of to-dos and sessions beside the chat";
const todoTitle = (index: number) =>
  index === 11 ? longTitle : index === 19 ? shortenedTitle : `To-do ${index}`;

const inProjectChat =
  (device: typeof iPad | typeof mac, use: (page: Page) => Promise<void>) => () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const cake = yield* remoteBrowser({ engine, todoTitle });
        yield* Effect.promise(async () => {
          const page = await cake.open(device);
          try {
            const chat = `/project-chat/${cake.projectChatId.split(":")[1]}`;
            await page.goto(new URL(chat, cake.origin).href);
            await allMarks(page);
            await use(page);
          } catch (error) {
            await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
            throw error;
          }
        });
      }).pipe(Effect.scoped),
    );
const marks = (page: Page) => page.locator("[data-scroll-navigator-mark]");
/**
 * The marks of older messages come later, and the height of the message box decides how many marks
 * fit. Both can come last. Each moves the marks, which hides an open label.
 */
const allMarks = async (page: Page) => {
  const navigator = page.getByRole("navigation", { name: "Scroll Navigator" });
  await browserExpect(marks(page).first()).toBeVisible();
  await browserExpect(navigator).toHaveAttribute("data-scroll-navigator-count", "300");
  await browserExpect
    .poll(() =>
      page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const stops = box('[data-slot="scroll-navigator-stops"]');
        return {
          aboveMessageBox: stops.bottom <= box('[data-slot="composer-dock"]').top,
          spare:
            Math.floor(stops.height / box("[data-scroll-navigator-mark]").height) -
            document.querySelectorAll("[data-scroll-navigator-mark]").length,
        };
      }),
    )
    .toEqual({ aboveMessageBox: true, spare: 0 });
};
const mark = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const line = (page: Page, name: string) => mark(page, name).locator("> span");
const tooltip = (page: Page) => page.getByRole("tooltip");
const terminal = (page: Page) => page.getByRole("button", { name: "Terminal", exact: true });
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" });
const color = (page: Page, name: string) =>
  line(page, name).evaluate((element) => getComputedStyle(element).backgroundColor);

/** Every tooltip from now on, also one that is soon gone. */
const recordTooltips = (page: Page) =>
  page.evaluate(() => {
    const shown: string[] = [];
    Object.assign(window, { shown });
    new MutationObserver(() => {
      for (const element of document.querySelectorAll("[role=tooltip]"))
        shown.push(element.textContent ?? "");
    }).observe(document.body, { childList: true, subtree: true });
  });
const recordedTooltips = async (page: Page) =>
  new Set(await page.evaluate(() => Reflect.get(window, "shown")));

describe("Cake on an iPad", () => {
  beforeAll(async () => {
    await rm(shots, { recursive: true, force: true });
    await mkdir(shots, { recursive: true });
  });

  it(
    "names the mark under the pencil, and the next one at once",
    inProjectChat(iPad, async (page) => {
      expect(await page.evaluate(() => matchMedia("(any-hover: hover)").matches)).toBe(false);
      const pen = pencil(page);
      const quiet = await color(page, "To-do: To-do 9");
      await pen.hover(mark(page, "To-do: To-do 9"));
      await browserExpect(tooltip(page)).toHaveText("To-do 9");
      await browserExpect(line(page, "To-do: To-do 9")).toHaveCSS("width", "16px");
      await browserExpect.poll(() => color(page, "To-do: To-do 9")).not.toBe(quiet);

      await page.evaluate(() => {
        const seen: string[] = [];
        Object.assign(window, { seen });
        const note = () => {
          seen.push(
            [...document.querySelectorAll("[role=tooltip]")].map((e) => e.textContent).join("|"),
          );
          requestAnimationFrame(note);
        };
        note();
      });
      await pen.hover(mark(page, "Topic: Topic 290"));
      await pen.hover(mark(page, `To-do: ${longTitle}`));
      await browserExpect(tooltip(page)).toHaveText(longTitle);
      // A frame without a label between them would be an empty entry.
      await browserExpect
        .poll(async () => {
          const seen = await page.evaluate<string[]>(() => Reflect.get(window, "seen"));
          return seen.filter((label, index) => label !== seen[index - 1]);
        })
        .toEqual(["To-do 9", "Topic 290", longTitle]);
      await browserExpect(line(page, "To-do: To-do 9")).toHaveCSS("width", "8px");
      await shot(page, "mark-under-pencil");

      // Beside its mark, and as wide as its words need although the one before was short.
      const label = (await tooltip(page).boundingBox())!;
      const button = (await mark(page, `To-do: ${longTitle}`).boundingBox())!;
      expect(label.width).toBe(208);
      expect(button.x - label.x - label.width).toBeCloseTo(6, 0);
      expect(label.y + label.height / 2).toBeCloseTo(button.y + button.height / 2, 0);

      // The chat can scroll beside it, as while an answer streams.
      await page.locator(".transcript").evaluate(async (element) => {
        const scrolled = new Promise((done) =>
          element.addEventListener("scroll", done, { once: true }),
        );
        element.scrollBy(0, -40);
        await scrolled;
        await new Promise(requestAnimationFrame);
      });
      await browserExpect(tooltip(page)).toHaveText(longTitle);

      await pen.lift();
      await browserExpect(tooltip(page)).toHaveCount(0);
      await browserExpect(line(page, `To-do: ${longTitle}`)).toHaveCSS("width", "8px");
    }),
    90_000,
  );

  it(
    "goes straight to the message under a finger and leaves no label",
    inProjectChat(iPad, async (page) => {
      await recordTooltips(page);
      const target = mark(page, "To-do: To-do 9");
      await target.tap();
      await browserExpect(target).toHaveAttribute("aria-current", "location");
      await browserExpect(page.getByText("Earlier question 289", { exact: true })).toBeInViewport();
      // A label that the tap had started would come before this one.
      await pencil(page).hover(terminal(page));
      await browserExpect(tooltip(page)).toHaveText("Terminal");
      expect(await recordedTooltips(page)).toEqual(new Set(["Terminal"]));
      await browserExpect(page.locator("[data-pointed]")).toHaveCount(0);
    }),
    90_000,
  );

  it(
    "says under the pencil what rows and icons leave out, and nothing to a finger",
    inProjectChat(iPad, async (page) => {
      const pen = pencil(page);
      await browserExpect(page.locator("[title]:not(iframe)")).toHaveCount(0);

      const heading = page.getByRole("button", { name: `Focus to-do: ${shortenedTitle}` });
      const words = heading.getByText(shortenedTitle);
      expect(await words.evaluate((text) => text.scrollWidth > text.clientWidth)).toBe(true);
      const before = await heading.boundingBox();
      await pen.hover(heading);
      await browserExpect(tooltip(page)).toHaveText(`Focus to-do: ${shortenedTitle}`);
      expect(await heading.boundingBox()).toEqual(before);
      await shot(page, "shortened-title");

      const status = page.getByRole("img", { name: "Open", exact: true }).first();
      await pen.hover(status);
      await browserExpect(tooltip(page)).toHaveText("Open");
      await shot(page, "status-icon");
      await pen.lift();
      await browserExpect(tooltip(page)).toHaveCount(0);

      await recordTooltips(page);
      await page.getByRole("img", { name: "Topic", exact: true }).last().tap();
      await pen.hover(terminal(page));
      await browserExpect(tooltip(page)).toHaveText("Terminal");
      expect(await recordedTooltips(page)).toEqual(new Set(["Terminal"]));
    }),
    90_000,
  );

  it(
    "names the mark with the keyboard focus",
    inProjectChat(iPad, async (page) => {
      // As after Tab, which reaches buttons only if Safari's settings allow it.
      await page.keyboard.press("Shift");
      await mark(page, "To-do: To-do 9").focus();
      await browserExpect(tooltip(page)).toHaveText("To-do 9");
      await browserExpect(line(page, "To-do: To-do 9")).toHaveCSS("width", "16px");
      await mark(page, "To-do: To-do 9").press("Enter");
      await browserExpect(mark(page, "To-do: To-do 9")).toHaveAttribute("aria-current", "location");
      await mark(page, "To-do: To-do 9").blur();
      await browserExpect(tooltip(page)).toHaveCount(0);
    }),
    90_000,
  );

  it(
    "names shortcuts once a real keyboard was used, until the page loads again",
    inProjectChat(iPad, async (page) => {
      const pen = pencil(page);
      const shows = async (text: string) => {
        await pen.lift();
        await pen.hover(terminal(page));
        await browserExpect(tooltip(page)).toHaveText(text);
      };
      await shows("Terminal");
      await shot(page, "tooltip-without-shortcut");

      // The on-screen keyboard. Safari names its keys as a real one does, and a large iPad has Tab.
      const box = page.getByRole("combobox", { name: "Message" });
      await box.tap();
      await page.keyboard.type("Hello there, 2 Cakes?");
      for (const key of ["Backspace", "Shift+Enter", "CapsLock", "Tab"])
        await page.keyboard.press(key);
      await browserExpect(box).toHaveValue(/^Hello there, 2 Cakes/);
      await shows("Terminal");

      await page.keyboard.press("ArrowLeft");
      // Also in the tooltip that is open.
      await browserExpect(tooltip(page)).toHaveText("Terminal (⌘J)");
      await shot(page, "tooltip-with-shortcut");
      await shows("Terminal (⌘J)");

      await page.reload();
      await allMarks(page);
      await shows("Terminal");
      // The first shortcut works, although nothing has named it.
      const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
      await browserExpect(workspace).toBeVisible();
      await page.keyboard.press("Meta+b");
      await browserExpect(workspace).toBeHidden();
      await shows("Terminal (⌘J)");
    }),
    120_000,
  );
});

it(
  "names marks and shortcuts for a mouse without a touch screen",
  inProjectChat(mac, async (page) => {
    await mark(page, "To-do: To-do 9").hover();
    await browserExpect(tooltip(page)).toHaveText("To-do 9");
    await browserExpect(line(page, "To-do: To-do 9")).toHaveCSS("width", "16px");
    await terminal(page).hover();
    await browserExpect(tooltip(page)).toHaveText("Terminal (⌘J)");
    await browserExpect(line(page, "To-do: To-do 9")).toHaveCSS("width", "8px");
  }),
  90_000,
);
