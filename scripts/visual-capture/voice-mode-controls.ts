import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import { compileInlineWidget } from "../../src/services/widgets/inline-widget-service";
import { buildRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";
import { boardSource } from "./widget-voice-mode";

const origin = "http://localhost";
const contentTypes: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
};

/** Everything in the top row of the board, from left to right, in front of the next thing. */
async function expectSeparate(page: Page) {
  const overlaps = await page.getByRole("dialog").evaluate((dialog) => {
    const header = dialog.querySelector("header")!;
    const items = [...header.querySelectorAll("button, [role=status], [role=combobox], h1, h2")]
      .filter((item) => !item.closest("[inert]") && item.checkVisibility())
      .map((item) => ({
        name: item.getAttribute("aria-label") ?? item.textContent,
        box: item.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.width > 0);
    const outside = items.filter(({ box }) => box.left < 0 || box.right > innerWidth);
    const over = items.flatMap((item, index) =>
      items
        .slice(index + 1)
        .filter(
          ({ box }) =>
            Math.min(box.right, item.box.right) - Math.max(box.left, item.box.left) > 0.5 &&
            Math.min(box.bottom, item.box.bottom) - Math.max(box.top, item.box.top) > 0.5,
        )
        .map((other) => `${item.name} overlaps ${other.name}`),
    );
    return [...over, ...outside.map(({ name }) => `${name} is outside`)];
  });
  expect(overlaps).toEqual([]);
}

/** The controls of voice mode on a touch screen, at the size that the capture asks for. */
export function createVoiceModeControlsScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  let url = "";
  let board = "";
  let view: Page;
  return {
    name: "voice-mode-controls",
    description:
      "Voice mode on a touch screen: unsent words while the user talks, is muted or has stopped, and while the agent works or answers, in a chat and on a board",
    states: ["chat", "board"].flatMap((place) =>
      ["", "-muted", "-unfinished", "-working", "-answer"].map((shows) => `${place}${shows}`),
    ),
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      const { token, document } = await compileInlineWidget("html", boardSource, "artifact", {
        scrollbarStyles: "",
      });
      board = document;
      const fixture = await buildRendererFixture("voice-mode-controls", paths.userData, theme);
      url = `${fixture.replace("file://", origin)}&browser&token=${token}`;
      return close;
    },
    async prepare(page, state) {
      const [place, shows] = state.split("-");
      const browser = await chromium.launch({ channel: "chromium-headless-shell" });
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      try {
        view = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
        view.setDefaultTimeout(20_000);
        view.on("pageerror", (error) => console.error(error));
        // Cake gives a widget's document only to a page that it served.
        await view.route(`${origin}/**`, async (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname.startsWith("/widget-assets/"))
            return route.fulfill({ body: board, contentType: "text/html" });
          const file = await readFile(fileURLToPath(`file://${pathname}`));
          const body =
            extname(pathname) === ".html"
              ? `${file}`
                  .replaceAll("file://", origin)
                  .replace("<link", '<meta name="viewport" content="width=device-width" /><link')
              : file;
          return route.fulfill({ body, contentType: contentTypes[extname(pathname)] });
        });
        await view.goto(`${url}${place === "board" ? "&board" : ""}`);
        const button = (name: string) => view.getByRole("button", { name, exact: true });
        await button(place === "board" ? "Voice mode" : "Enter voice mode").tap();
        const mute = button(place === "board" ? "Mute" : "Mute input");
        await expect(mute).toBeEnabled();
        const talk = (talking: boolean) =>
          view.evaluate(
            (now) => Object.assign(Reflect.get(globalThis, "voice"), { talking: now }),
            talking,
          );
        await talk(true);
        await expect(button("Send now")).toBeVisible();
        await expect(button("Clear what you said")).toBeVisible();
        // test-time: process — The made-up recognizer writes four words a second.
        await view.waitForTimeout(2_500);
        if (shows === "muted") await mute.tap();
        if (shows === "unfinished") {
          await talk(false);
          await expect(view.getByText("Not finished yet?")).toBeAttached();
        }
        if (shows === "working" || shows === "answer") {
          await view.evaluate(
            (action) => Reflect.get(globalThis, "voice")[action](),
            shows === "working" ? "work" : "answer",
          );
          await expect(
            view.getByText(
              place === "board"
                ? "Not sent yet, waits for the agent"
                : "Sent when the agent is done",
            ),
          ).toBeAttached();
        }
        if (shows === "answer") await expect(button("Stop answer")).toBeVisible();
        await expect(button("Send now")).toBeVisible();
        await expect(button("Clear what you said")).toBeVisible();
        if (place === "board") await expectSeparate(view);
        await view.waitForFunction(() => document.fonts.status === "loaded");
      } catch (error) {
        await browser.close();
        throw error;
      }
      return () => browser.close();
    },
    region: () => view.locator("body"),
  };
}
