import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { seedBlindersComparison } from "../../scripts/visual-capture/scenarios";
import { openProjectChat, openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const imageName = "Appearance settings in light mode";
const removeName = `Remove blinders: ${imageName}`;
const restoreName = `Restore blinders: ${imageName}`;
const shaded = "brightness(0.25)";

test("Dynamic Theme and Blinders preserve brightness and image controls across chat and fullscreen", async ({}, info) => {
  test.setTimeout(75_000);
  const root = await mkdtemp(join(tmpdir(), "cake-appearance-controls-"));
  const paths = {
    cakeHome: join(root, "cake-home"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  try {
    const fixturePath = await seedBlindersComparison(paths);
    const app = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: paths.userData,
        CAKE_HOME: paths.cakeHome,
        PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const dark = await app.evaluate(({ nativeImage }) =>
        nativeImage
          .createFromBitmap(Buffer.from([18, 18, 18, 255]), { width: 1, height: 1 })
          .toPNG()
          .toString("base64"),
      );
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1240, height: 900 });
      await page.clock.setFixedTime(new Date(2026, 0, 15, 19));
      await page.emulateMedia({ colorScheme: "dark" });
      const appearance = async () => {
        await openSettings(page);
        await page.getByRole("button", { name: /^Appearance/ }).click();
      };
      const backToChat = () =>
        page.getByRole("button", { name: "Back to chat", exact: true }).click();
      // Park away from both the navigation rail and the image in every rest capture.
      const mouseAway = () => page.mouse.move(1238, 2);
      const capture = (name: string) =>
        page.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });
      const dynamic = page.getByRole("switch", { name: "Dynamic Theme" });
      const blinders = page.getByRole("switch", { name: "Blinders Mode" });
      const html = page.locator("html");

      // The fixture is a real Electron screenshot of the app in an isolated profile.
      await appearance();
      await page.getByRole("button", { name: "Light", exact: true }).click();
      await expect(html).toHaveAttribute("data-theme", "light");
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await mouseAway();
      const theme = page.locator("#setting-theme");
      await expect(theme).toBeVisible();
      const { x, y, width } = (await theme.boundingBox())!;
      const firstCard = page
        .getByRole("group", { name: "Light themes" })
        .getByRole("button")
        .first();
      await expect(firstCard).toBeVisible();
      const card = (await firstCard.boundingBox())!;
      // Include the theme controls and the first gallery row, not the long scrolling gallery.
      const bright = (
        await page.screenshot({
          path: fixturePath,
          animations: "disabled",
          clip: { x, y, width, height: card.y + card.height - y + 6 },
        })
      ).toString("base64");

      await page.getByRole("button", { name: "System", exact: true }).click();
      await expect(dynamic).not.toBeChecked();
      await expect(blinders).not.toBeChecked();
      await dynamic.click();
      await expect(page.getByLabel("Dark starts")).toHaveValue("19:00");
      await expect(page.getByLabel("Dark ends")).toHaveValue("07:00");
      await page.getByLabel("Dark starts").fill("18:45");
      await page.getByLabel("Dark ends").fill("06:30");
      await expect(html).toHaveAttribute("data-theme", "dark");
      await expect(blinders).not.toBeChecked();
      await backToChat();
      await openProjectChat(page, "visual-capture-project");
      await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
      await mouseAway();

      const opener = page.getByRole("button", { name: `View ${imageName} enlarged` });
      const inline = opener.getByRole("img");
      const remove = page.getByRole("button", { name: removeName, exact: true });
      const restore = page.getByRole("button", { name: restoreName, exact: true });
      await expect(inline).toHaveCSS("filter", "none");
      await expect
        .poll(() => inline.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
      await expect(remove).toHaveCount(0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const originalPixels = await inline.screenshot({ animations: "disabled" });
      const inlineSize = () =>
        inline.evaluate((img) => {
          const { width, height } = img.getBoundingClientRect();
          return { width, height };
        });
      const originalSize = await inlineSize();
      await capture("01-inline-original");

      await appearance();
      await blinders.click();
      await expect(blinders).toBeChecked();
      await backToChat();
      await mouseAway();
      await expect(html).toHaveAttribute("data-theme", "dark");
      await expect(inline).toHaveCSS("filter", shaded);
      await expect(remove).toHaveCSS("opacity", "0");
      await expect(remove).toHaveCSS("pointer-events", "none");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      expect(await inlineSize()).toEqual(originalSize);
      await capture("02-inline-dimmed");

      await inline.hover();
      await expect(remove).toHaveCSS("opacity", "1");
      await capture("03-inline-hover");
      await remove.click();
      await mouseAway();
      await expect(restore).toHaveCSS("opacity", "0");
      await expect(inline).toHaveCSS("filter", "none");
      await expect(page.getByRole("dialog", { name: imageName })).toHaveCount(0);
      expect(await inlineSize()).toEqual(originalSize);
      expect((await inline.screenshot({ animations: "disabled" })).equals(originalPixels)).toBe(
        true,
      );
      await capture("04-inline-after-click");

      // Cake reserves plain Tab for writing; Option+Tab uses native focus navigation.
      await opener.focus();
      await page.keyboard.press("Alt+Tab");
      await expect(restore).toBeFocused();
      await expect(restore).toHaveCSS("opacity", "1");
      await page.keyboard.press("Space");
      await expect(inline).toHaveCSS("filter", shaded);
      await expect(remove).toBeFocused();

      // The same open chat follows the schedule when the clock changes.
      await page.clock.setFixedTime(new Date(2026, 0, 16, 6, 30));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(html).toHaveAttribute("data-theme", "light");
      await expect(inline).toHaveCSS("filter", "none");
      await expect(remove).toBeHidden();
      await page.clock.setFixedTime(new Date(2026, 0, 16, 18, 45));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(inline).toHaveCSS("filter", shaded);

      await opener.click();
      await mouseAway();
      const viewer = page.getByRole("dialog", { name: imageName, exact: true });
      const enlarged = viewer.getByRole("img", { name: imageName });
      const fullscreenRemove = viewer.getByRole("button", { name: removeName, exact: true });
      const fullscreenRestore = viewer.getByRole("button", { name: restoreName, exact: true });
      await expect(enlarged).toHaveCSS("filter", shaded);
      await expect(fullscreenRemove).toHaveCSS("opacity", "0");
      await enlarged.hover();
      await expect(fullscreenRemove).toHaveCSS("opacity", "1");
      await capture("05-fullscreen-hover");
      await fullscreenRemove.click();
      await mouseAway();
      await expect(fullscreenRestore).toHaveCSS("opacity", "0");
      await expect(enlarged).toHaveCSS("filter", "none");
      await capture("06-fullscreen-after-click");
      await viewer.getByRole("button", { name: `Exit fullscreen ${imageName}` }).focus();
      await page.keyboard.press("Alt+Tab");
      await expect(fullscreenRestore).toBeFocused();
      await expect(fullscreenRestore).toHaveCSS("opacity", "1");
      await page.keyboard.press("Enter");
      await expect(enlarged).toHaveCSS("filter", shaded);
      await page.keyboard.press("Space");
      await expect(enlarged).toHaveCSS("filter", "none");
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      await expect(inline).toHaveCSS("filter", "none");

      // System-mode changes also drive protection. Composer attachments use the same policy.
      await appearance();
      await dynamic.click();
      await expect(html).toHaveAttribute("data-theme", "system");
      await expect(blinders).toBeChecked();
      await backToChat();
      const composer = page
        .locator('[data-slot="chat"]:visible')
        .getByRole("combobox", { name: /^Message/ });
      await composer.evaluate(
        (element, inputs) => {
          const clipboard = new DataTransfer();
          for (const [label, data] of Object.entries(inputs)) {
            clipboard.items.add(
              new File(
                [Uint8Array.from(atob(data), (character) => character.charCodeAt(0))],
                `${label}.png`,
                { type: "image/png" },
              ),
            );
          }
          element.dispatchEvent(
            new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: clipboard,
            }),
          );
        },
        { bright, dark },
      );
      const brightAttachment = page.getByRole("img", { name: "bright.png", exact: true });
      const darkAttachment = page.getByRole("img", { name: "dark.png", exact: true });
      const attachmentRemove = page.getByRole("button", {
        name: "Remove blinders: bright.png",
        exact: true,
      });
      await expect(brightAttachment).toHaveCSS("filter", shaded);
      await expect
        .poll(() => darkAttachment.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(1);
      await darkAttachment.hover();
      await expect(darkAttachment).toHaveCSS("opacity", "1");
      await expect(darkAttachment).toHaveCSS("filter", "none");
      await expect(page.getByRole("button", { name: /blinders: dark\.png/ })).toHaveCount(0);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(brightAttachment).toHaveCSS("filter", "none");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(brightAttachment).toHaveCSS("filter", shaded);
      await expect(attachmentRemove).toHaveCSS("opacity", "0");

      // Emulate a touch input, then tap without moving a mouse onto the image.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      await expect(attachmentRemove).toHaveCSS("opacity", "1");
      await expect(attachmentRemove).toHaveCSS("pointer-events", "auto");
      const target = (await attachmentRemove.boundingBox())!;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }],
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(brightAttachment).toHaveCSS("filter", "none");
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp.detach();
      await page.getByRole("button", { name: "Remove bright.png" }).click();
      await expect(brightAttachment).toHaveCount(0);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
