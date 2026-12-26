import type { Page } from "@playwright/test";

/**
 * What an iPhone 15 does to a page opened from the Home Screen with the default status bar. In
 * portrait iOS draws the status bar above the page, on the page's background color; in landscape
 * it hides it. No headless browser reports safe areas or standalone display, so the served styles
 * are changed to match. This shows Cake's layout, not iOS itself.
 */
interface Screen {
  readonly width: number;
  readonly height: number;
}

const isLandscape = ({ width, height }: Screen) => width > height;
const statusBarHeight = (screen: Screen) => (isLandscape(screen) ? 0 : 59);

export const homeScreenInsets = (screen: Screen) =>
  isLandscape(screen)
    ? { top: 0, right: 59, bottom: 21, left: 59 }
    : { top: 0, right: 0, bottom: 34, left: 0 };

export const homeScreenViewport = (screen: Screen) => ({
  width: screen.width,
  height: screen.height - statusBarHeight(screen),
});

export async function simulateHomeScreen(page: Page, screen: Screen) {
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      matchMedia(query.replace("(display-mode: standalone)", "(min-width: 0)"));
  });
  await page.route(/\.css$/, async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    for (const [side, inset] of Object.entries(homeScreenInsets(screen)))
      body = body.replaceAll(
        new RegExp(`env\\(safe-area-inset-${side}(,[^()]*)?\\)`, "g"),
        `${inset}px`,
      );
    body = body.replaceAll(/\(display-mode: ?standalone\)/g, "(min-width: 0)");
    await route.fulfill({ response, body });
  });
}

/** The page's screenshot with the status bar, home indicator and camera cutout drawn on it. */
export async function captureHomeScreen(page: Page, screen: Screen) {
  const png = await page.screenshot({ animations: "disabled", type: "png", scale: "css" });
  const { background, foreground } = await page.evaluate(() => {
    const { backgroundColor, color } = getComputedStyle(document.body);
    return { background: backgroundColor, foreground: color };
  });
  const top = statusBarHeight(screen);
  const { height } = homeScreenViewport(screen);
  const shown = page.viewportSize()?.height ?? height;
  const frame = await page.context().newPage();
  try {
    await frame.setViewportSize({ width: screen.width, height: screen.height });
    await frame.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>
      body{margin:0;position:relative;height:100vh;overflow:hidden;background:${background};color:${foreground};font:600 16px -apple-system}
      img{position:absolute;left:0;top:${top}px;width:100%}
      i{position:absolute;background:${foreground};border-radius:99px}
      .camera{background:#000}
      .keyboard{position:absolute;inset:${top + shown}px 0 0;display:${shown < height ? "grid" : "none"};place-items:center;background:#8886}
      b{position:absolute;top:20px;left:52px}</style>
      <img src="data:image/png;base64,${png.toString("base64")}">
      <div class="keyboard">Keyboard</div>
      ${top ? "<b>9:41</b>" : ""}
      <i class="camera" style="${top ? "top:11px;left:50%;margin-left:-62px;width:124px;height:36px" : "left:11px;top:50%;margin-top:-62px;width:36px;height:124px"}"></i>
      <i style="bottom:8px;left:50%;width:${top ? 140 : 220}px;margin-left:-${top ? 70 : 110}px;height:5px"></i>`);
    return await frame.screenshot({ type: "png", scale: "css" });
  } finally {
    await frame.close();
  }
}
