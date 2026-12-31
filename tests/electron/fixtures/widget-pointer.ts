import { writeFile } from "node:fs/promises";
import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

/** On hidden X11 windows, the iframe can still take the hit instead of its document while
 * Chromium updates its input regions. Move until the control itself receives the hover.
 * Never retry the click: it can already have changed the widget's state. */
export async function clickInFrame(target: Locator) {
  if (process.platform === "linux") {
    const { mouse } = target.page();
    await target.scrollIntoViewIfNeeded();
    await expect
      .poll(
        async () => {
          const box = await target.boundingBox();
          if (!box) return false;
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          await mouse.move(x - 1, y);
          await mouse.move(x, y);
          return target.evaluate((element) => element.matches(":hover"));
        },
        { timeout: 8_000 },
      )
      .toBe(true);
  }
  await target.click();
}

/** Playwright's screenshot can stall on a hidden native X11 window. Capture the actual
 * window surface instead; offscreen rendering would lose clicks in child frames. */
export async function captureWidgetWindow(
  app: ElectronApplication,
  page: Page,
  path: string,
  scale: "css" | "device" = "css",
) {
  if (process.platform !== "linux") {
    await page.screenshot({ scale, path });
    return;
  }
  const window = await app.browserWindow(page);
  try {
    const png = await window.evaluate(async (native, scale) => {
      const image = await native.webContents.capturePage(undefined, { stayHidden: true });
      if (image.isEmpty()) throw new Error("Empty widget window capture");
      return image.toPNG(scale === "css" ? { scaleFactor: 1 } : undefined).toString("base64");
    }, scale);
    await writeFile(path, Buffer.from(png, "base64"));
  } finally {
    await window.dispose();
  }
}
