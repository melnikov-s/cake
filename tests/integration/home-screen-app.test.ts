import assert from "node:assert/strict";
import { resolve } from "node:path";
import {
  chromium,
  devices,
  expect as browserExpect,
  type Locator,
  type Page,
} from "@playwright/test";
import { Effect } from "effect";
import { expect, it } from "vitest";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../src/server/NetworkListener";
import {
  homeScreenInsets,
  homeScreenViewport,
  simulateHomeScreen,
} from "../../scripts/visual-capture/home-screen";
import { browserBackendAdapter, browserTestModel } from "./fixtures/browser-backend";
import { browserRail } from "./fixtures/browser-navigation";
import { makeNetworkTestBackend } from "./fixtures/network-backend";

const portrait = { width: 393, height: 852 };
const landscape = { width: 852, height: 393 };

/** The built browser app, opened from a phone's Home Screen or in a browser tab. */
async function withPhone(
  screen: { width: number; height: number; tab?: boolean },
  run: (page: Page) => Promise<void>,
  prepare?: (page: Page) => Promise<void>,
) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const backend = yield* makeNetworkTestBackend({
        adapter: browserBackendAdapter("/project", true).adapter,
        models: [browserTestModel],
      });
      const listener = yield* openNetworkListener(
        { port: 0, browserAssetsDirectory: resolve("out/browser") },
        {
          homeDirectory: "/home/test",
          cakeChat: {
            agentDirectory: "/agent",
            location: cakeChatLocations.make({
              homeDirectory: "/home/test",
              sessionDirectory: "/chat",
            }),
          },
        },
      ).pipe(Effect.provideContext(backend.context));
      assert.equal(listener.address._tag, "InetAddressV4");
      const url = `http://127.0.0.1:${listener.address.port}`;
      yield* Effect.promise(async () => {
        const browser = await chromium.launch({ channel: "chromium-headless-shell" });
        try {
          const context = await browser.newContext({
            ...devices["Pixel 7"],
            viewport: homeScreenViewport(screen),
          });
          const page = await context.newPage();
          page.setDefaultTimeout(15_000);
          if (screen.tab) {
            const devtools = await context.newCDPSession(page);
            await devtools.send("Emulation.setSafeAreaInsetsOverride", {
              insets: homeScreenInsets(screen),
            });
          } else await simulateHomeScreen(page, screen);
          await prepare?.(page);
          await page.goto(url);
          await browserExpect(composer(page)).toBeVisible();
          await run(page);
        } finally {
          await browser.close();
        }
      });
    }).pipe(Effect.scoped),
  );
}

const composer = (page: Page) =>
  page
    .locator('[data-slot="workspace"] form')
    .filter({ has: page.getByRole("button", { name: "Send", exact: true }) });

const edges = async (locator: Locator) => {
  const box = await locator.boundingBox();
  assert.ok(box);
  return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
};

/** What the browser paints for a CSS color, to compare different notations. */
const painted = (page: Page, colors: string[]) =>
  page.evaluate(
    (colors) =>
      colors.map((color) => {
        const canvas = new OffscreenCanvas(1, 1).getContext("2d")!;
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data];
      }),
    colors,
  );

it("colors the phone's bars like the title bar in Cake's theme, not only the system's", async () => {
  await withPhone(portrait, async (page) => {
    const themeColors = () =>
      page
        .locator('meta[name="theme-color"]')
        .evaluateAll((tags) => tags.map((tag) => tag.getAttribute("content") ?? ""));
    const titleBar = () =>
      page
        .locator("main.bg-chassis")
        .evaluate((element) => getComputedStyle(element).backgroundColor);
    const authored = await page.evaluate(async () => {
      const html = await (await fetch("/")).text();
      return [...html.matchAll(/name="theme-color"[^>]*content="([^"]*)"/g)].map(
        (match) => match[1]!,
      );
    });
    expect(authored).toHaveLength(2);
    const shown: number[][] = [];
    for (const [index, theme] of (["light", "dark"] as const).entries()) {
      // Cake's own setting, while the system stays light.
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await browserExpect
        .poll(async () => {
          const [bar, ...tags] = await painted(page, [await titleBar(), ...(await themeColors())]);
          return tags.length === 2 && tags.every((tag) => String(tag) === String(bar));
        })
        .toBe(true);
      const [bar, first] = await painted(page, [await titleBar(), authored[index]!]);
      shown.push(bar!);
      // The page's own tags, before the app starts.
      for (const [channel, value] of first!.entries())
        expect(Math.abs(value - bar![channel]!)).toBeLessThanOrEqual(1);
    }
    expect(shown[0]).not.toEqual(shown[1]);
  });
});

it.each([
  { orientation: "portrait", screen: portrait },
  { orientation: "landscape", screen: landscape },
])("fills the screen in $orientation and keeps controls clear of its edges", async ({ screen }) => {
  const insets = homeScreenInsets(screen);
  const { width, height } = homeScreenViewport(screen);
  await withPhone(screen, async (page) => {
    const expectClear = async (locator: Locator, bottom = insets.bottom) => {
      const box = await edges(locator);
      expect(box.left).toBeGreaterThanOrEqual(insets.left);
      expect(box.right).toBeLessThanOrEqual(width - insets.right);
      expect(box.bottom).toBeLessThanOrEqual(height - bottom);
    };
    // The home indicator itself reaches 13px up.
    const indicator = 13;
    // The transcript runs to the bottom edge, below the composer.
    const transcript = page.locator(".transcript").first();
    await browserExpect.poll(async () => (await edges(transcript)).bottom).toBe(height);
    await expectClear(composer(page), indicator + 4);
    expect((await edges(composer(page))).bottom).toBeGreaterThan(height - insets.bottom);

    const rail = await browserRail(page);
    await browserExpect.poll(async () => (await edges(rail)).left).toBe(0);
    expect((await edges(rail)).bottom).toBe(height);
    await rail.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expectClear(rail.getByRole("button", { name: "Settings", exact: true }), indicator + 4);

    await rail.getByRole("button", { name: "New session", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await browserExpect(dialog).toBeVisible();
    await expectClear(dialog.locator(":scope > *").first());
    await page.keyboard.press("Escape");

    await (await browserRail(page)).getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.locator("#settings-content-scroll");
    await browserExpect(settings).toBeVisible();
    expect((await edges(settings)).bottom).toBe(height);
    await settings.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    const lastLine = await settings.evaluate((element) => {
      const content = element.lastElementChild!;
      return parseFloat(getComputedStyle(content).paddingBottom);
    });
    expect(lastLine).toBe(16 + insets.bottom);
  });
});

it("fills the screen when iOS leaves the home indicator out of the visible height", async () => {
  const { height } = homeScreenViewport(portrait);
  await withPhone(
    portrait,
    async (page) => {
      const bottom = async () => (await edges(page.locator("#root"))).bottom;
      const gap = async () => (await bottom()) - (await edges(composer(page))).bottom;
      expect(await bottom()).toBe(height);
      expect(await gap()).toBeGreaterThan(17);
      // The keyboard covers the indicator, so the composer sits right on it.
      await page.evaluate(() => {
        Object.assign(window, { visibleHeight: innerHeight - 336 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await browserExpect.poll(bottom).toBe(height - 336);
      await browserExpect.poll(gap).toBeLessThanOrEqual(13);
      await page.evaluate(() => {
        Object.assign(window, { visibleHeight: innerHeight - 34 });
        visualViewport!.dispatchEvent(new Event("resize"));
      });
      await browserExpect.poll(bottom).toBe(height);
      await browserExpect.poll(gap).toBeGreaterThan(17);
    },
    async (page) => {
      await page.addInitScript(() => {
        Object.defineProperty(visualViewport!, "height", {
          get: () => Reflect.get(window, "visibleHeight") ?? innerHeight - 34,
        });
      });
    },
  );
});

it("keeps the whole app clear of the screen's edges in a browser tab", async () => {
  await withPhone({ ...landscape, tab: true }, async (page) => {
    const { left, right, bottom } = homeScreenInsets(landscape);
    expect(await edges(page.locator("main").first())).toEqual({
      left,
      right: landscape.width - right,
      top: 0,
      bottom: landscape.height - bottom,
    });
    const gap = landscape.height - bottom - (await edges(composer(page))).bottom;
    expect(gap).toBeCloseTo(12, 0);
  });
});
