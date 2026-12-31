import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { seedBlindersComparison } from "../../scripts/visual-capture/scenarios";
import { openProjectChat, openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const imageName = "Appearance settings in light mode";
const secondImageName = "Second copy of the Appearance settings";
const revealButton = (scope: Locator) =>
  scope.getByRole("button", { name: "Remove blinders", exact: true });

async function expectRevealAtRest(image: Locator, reveal: Locator) {
  await expect(image).toHaveCSS("filter", shaded);
  await expect(reveal).toBeVisible();
  await expect(reveal).toBeEmpty(); // Its SVG is decorative, not a visible label.
  await expect(reveal.locator("svg")).toBeVisible();
  await expect(reveal).toHaveCSS("opacity", "1");
  await expect(reveal).toHaveCSS("pointer-events", "auto");
  expect(await image.evaluate((img) => img.matches(":hover"))).toBe(false);
  expect(await reveal.evaluate((button) => button.matches(":hover, :focus"))).toBe(false);
  const [photo, button] = await Promise.all([image.boundingBox(), reveal.boundingBox()]);
  expect(button!.y - photo!.y).toBeGreaterThanOrEqual(0);
  expect(button!.y - photo!.y).toBeLessThanOrEqual(8);
  const rightInset = photo!.x + photo!.width - button!.x - button!.width;
  expect(rightInset).toBeGreaterThanOrEqual(0);
  expect(rightInset).toBeLessThanOrEqual(8);
}

const imageSize = (image: Locator) =>
  image.evaluate((img) => {
    const { width, height } = img.getBoundingClientRect();
    return { width, height };
  });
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
      const capture = (image: Locator, name: string) =>
        image.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });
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
      const remove = revealButton(opener.locator(".."));
      const secondOpener = page.getByRole("button", { name: `View ${secondImageName} enlarged` });
      const secondInline = secondOpener.getByRole("img");
      const secondRemove = revealButton(secondOpener.locator(".."));
      await expect(inline).toHaveCSS("filter", "none");
      await expect
        .poll(() => inline.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
      await expect(remove).toHaveCount(0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // Keep the crop clear of the transcript's scroll fades in both states.
      const centerInline = () =>
        inline.evaluate((img) => img.scrollIntoView({ block: "center", behavior: "instant" }));
      await centerInline();
      const originalPixels = await capture(inline, "00-inline-original");
      const originalSize = await imageSize(inline);

      await appearance();
      await blinders.click();
      await expect(blinders).toBeChecked();
      await backToChat();
      await mouseAway();
      await expect(html).toHaveAttribute("data-theme", "dark");
      await expectRevealAtRest(inline, remove);
      await centerInline();
      expect(await imageSize(inline)).toEqual(originalSize);
      await capture(inline, "01-inline-at-rest");

      await remove.click();
      await mouseAway();
      await expect(remove).toHaveCount(0);
      await expect(inline).toHaveCSS("filter", "none");
      await expect(page.getByRole("dialog", { name: imageName })).toHaveCount(0);
      expect(await imageSize(inline)).toEqual(originalSize);
      const restoredPixels = await capture(inline, "02-inline-after-activation");
      // `nativeImage.toBitmap` converts colors, which adds a rounding step of its own.
      const largestChannelChange = await page.evaluate(
        async ([before, after]) => {
          const decode = async (png: string) => {
            const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }), {
              colorSpaceConversion: "none",
            });
            const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
            context.drawImage(image, 0, 0);
            // Chromium smooths the rounded corners differently from one capture to the next.
            const corner = 8;
            for (const x of [0, image.width - corner])
              for (const y of [0, image.height - corner]) context.clearRect(x, y, corner, corner);
            return context.getImageData(0, 0, image.width, image.height);
          };
          const original = await decode(before);
          const restored = await decode(after);
          if (restored.width !== original.width || restored.height !== original.height) return 255;
          return original.data.reduce(
            (delta, channel, index) => Math.max(delta, Math.abs(channel - restored.data[index]!)),
            0,
          );
        },
        [originalPixels.toString("base64"), restoredPixels.toString("base64")] as const,
      );
      // Chromium can round composited channels by one 8-bit step between captures.
      expect(largestChannelChange).toBeLessThanOrEqual(1);
      await expect(secondInline).toHaveCSS("filter", shaded);
      await expect(secondRemove).toBeVisible();

      await opener.click();
      const firstViewer = page.getByRole("dialog", { name: imageName, exact: true });
      await expect(firstViewer.getByRole("img", { name: imageName })).toHaveCSS("filter", "none");
      await expect(revealButton(firstViewer)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();

      // The same open chat follows the schedule when the clock changes.
      await page.clock.setFixedTime(new Date(2026, 0, 16, 6, 30));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(html).toHaveAttribute("data-theme", "light");
      await expect(secondInline).toHaveCSS("filter", "none");
      await expect(secondRemove).toBeHidden();
      await page.clock.setFixedTime(new Date(2026, 0, 16, 18, 45));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(secondInline).toHaveCSS("filter", shaded);
      await expect(inline).toHaveCSS("filter", "none");

      await secondOpener.click();
      await mouseAway();
      const viewer = page.getByRole("dialog", { name: secondImageName, exact: true });
      const enlarged = viewer.getByRole("img", { name: secondImageName });
      const fullscreenRemove = revealButton(viewer);
      await expectRevealAtRest(enlarged, fullscreenRemove);
      const fullscreenSize = await imageSize(enlarged);
      await capture(enlarged, "03-fullscreen-at-rest");

      // Cake reserves plain Tab for writing. On Linux Alt+Tab does not move
      // focus in Chromium, so traverse back into the viewer from the next control.
      if (process.platform === "linux") {
        await viewer.locator("xpath=following::button[not(@disabled)][1]").focus();
        await page.keyboard.press("Shift+Tab");
      } else {
        await viewer.getByRole("button", { name: `Exit fullscreen ${secondImageName}` }).focus();
        await page.keyboard.press("Alt+Tab");
      }
      await expect(fullscreenRemove).toBeFocused();
      await expect(fullscreenRemove).toHaveCSS("outline-style", "solid");
      await expect(fullscreenRemove).toHaveCSS("outline-width", "2px");
      await page.keyboard.press("Space");
      await expect(fullscreenRemove).toHaveCount(0);
      await expect(enlarged).toHaveCSS("filter", "none");
      await expect(enlarged).toBeFocused();
      expect(await imageSize(enlarged)).toEqual(fullscreenSize);
      await enlarged.blur();
      await capture(enlarged, "04-fullscreen-after-activation");
      await page.keyboard.press("Escape");
      await expect(secondOpener).toBeFocused();
      await expect(secondInline).toHaveCSS("filter", "none");
      await expect(secondRemove).toHaveCount(0);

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
      const tileFor = (name: string) =>
        page.locator('[data-slot="attachment-tile"]').filter({
          has: page.getByRole("img", { name, exact: true }),
        });
      const attachmentRemove = revealButton(tileFor("bright.png"));
      const dismissAttachment = tileFor("bright.png").getByRole("button", {
        name: "Remove bright.png",
        exact: true,
      });
      await expect(brightAttachment).toHaveCSS("filter", shaded);
      await expect
        .poll(() => darkAttachment.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(1);
      await expect(darkAttachment).toHaveCSS("opacity", "1");
      await expect(darkAttachment).toHaveCSS("filter", "none");
      await expect(revealButton(tileFor("dark.png"))).toHaveCount(0);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(brightAttachment).toHaveCSS("filter", "none");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(brightAttachment).toHaveCSS("filter", shaded);
      await expect(attachmentRemove).toHaveCSS("opacity", "1");

      // Emulate a touch input, then tap without moving a mouse onto the image.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      await expect(attachmentRemove).toHaveCSS("opacity", "1");
      await expect(attachmentRemove).toHaveCSS("pointer-events", "auto");
      const target = (await attachmentRemove.boundingBox())!;
      const dismiss = (await dismissAttachment.boundingBox())!;
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
      expect(target.x + target.width).toBeLessThanOrEqual(dismiss.x);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }],
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(brightAttachment).toHaveCSS("filter", "none");
      await expect(attachmentRemove).toHaveCount(0);
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp.detach();
      await dismissAttachment.click();
      await expect(brightAttachment).toHaveCount(0);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
