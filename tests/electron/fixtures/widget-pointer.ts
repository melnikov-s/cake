import { writeFile } from "node:fs/promises";
import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

/** Chromium throttles undrawn native X11 surfaces to one frame per second.
 * Consume tiny frames until the page closes so controls stabilize and pointer
 * moves reach their targets, without showing the window or changing input. */
export async function keepWidgetFramesPainting(page: Page) {
  if (process.platform !== "linux") return;
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", ({ sessionId }) => {
    // The application can close while the final acknowledgment is in flight.
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    maxWidth: 16,
    maxHeight: 16,
    quality: 1,
  });
}

/** On hidden X11 windows, the iframe can still take the hit instead of its document while
 * Chromium updates its input regions. Move until the control itself receives the hover.
 * Never retry the click: it can already have changed the widget's state. */
export async function pointInFrame(target: Locator) {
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

export async function clickInFrame(target: Locator) {
  if (process.platform === "linux") await pointInFrame(target);
  await target.click();
}

/** Playwright's screenshot can stall on a hidden native X11 window. Capture the actual
 * window surface instead; offscreen rendering would lose clicks in child frames. */
export async function captureWidgetWindow(
  app: ElectronApplication,
  target: Page | Locator,
  path: string,
  scale: "css" | "device" = "css",
) {
  if (process.platform !== "linux") {
    return target.screenshot({ scale, path });
  }
  const page = "page" in target ? target.page() : target;
  const clip = "boundingBox" in target ? await target.boundingBox() : undefined;
  if (clip === null) throw new Error("Widget frame is not painted");
  const window = await app.browserWindow(page);
  try {
    const png = await window.evaluate(
      async (native, { scale, clip }) => {
        const image = await native.webContents.capturePage(clip, { stayHidden: true });
        if (image.isEmpty()) throw new Error("Empty widget window capture");
        return image.toPNG(scale === "css" ? { scaleFactor: 1 } : undefined).toString("base64");
      },
      { scale, clip },
    );
    const bytes = Buffer.from(png, "base64");
    await writeFile(path, bytes);
    return bytes;
  } finally {
    await window.dispose();
  }
}
