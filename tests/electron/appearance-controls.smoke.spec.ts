import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { leaveRail, openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("Dynamic Theme drives Blinders in chat, preserving per-image reveal and preview", async ({}, info) => {
  test.setTimeout(75_000);
  const root = await mkdtemp(join(tmpdir(), "cake-appearance-controls-"));
  const paths = {
    cakeHome: join(root, "cake-home"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  try {
    await findVisualCaptureScenario("relative-chat-images")!.seed(paths, "light");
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
      const { bright, dark } = await app.evaluate(({ nativeImage }) => {
        const width = 384;
        const height = 96;
        const bitmap = Buffer.alloc(width * height * 4, 255);
        // A bright, screenshot-like test card with a toolbar and four swatches.
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const swatch = y >= 30 && y < 74 && x >= 16 && x < 368 && (x - 16) % 90 < 80;
            const offset = (y * width + x) * 4;
            if (swatch || y < 18) {
              bitmap[offset] = 203 + Math.floor(x / 90) * 11;
              bitmap[offset + 1] = y < 18 ? 225 : 212;
              bitmap[offset + 2] = y < 18 ? 218 : 182;
            }
          }
        return {
          bright: nativeImage
            .createFromBitmap(bitmap, { width, height })
            .toPNG()
            .toString("base64"),
          dark: nativeImage
            .createFromBitmap(Buffer.from([18, 18, 18, 255]), { width: 1, height: 1 })
            .toPNG()
            .toString("base64"),
        };
      });
      const hash = createHash("sha256").update(paths.project).digest("hex");
      await writeFile(
        join(paths.cakeHome, "pi", "project-chats", hash, "scratch", "pgj", "top-light.png"),
        Buffer.from(bright, "base64"),
      );
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1240, height: 900 });
      await page.clock.setFixedTime(new Date(2026, 0, 15, 19));
      await page.emulateMedia({ colorScheme: "dark" });
      await openSettings(page);
      await page.getByRole("button", { name: /^Appearance/ }).click();
      await page.getByRole("button", { name: "System", exact: true }).click();
      const dynamic = page.getByRole("switch", { name: "Dynamic Theme" });
      const blinders = page.getByRole("switch", { name: "Blinders Mode" });
      await expect(dynamic).not.toBeChecked();
      await expect(blinders).not.toBeChecked();
      await dynamic.click();
      await expect(page.getByLabel("Dark starts")).toHaveValue("19:00");
      await expect(page.getByLabel("Dark ends")).toHaveValue("07:00");
      await page.getByLabel("Dark starts").fill("18:45");
      await page.getByLabel("Dark ends").fill("06:30");
      await expect(blinders).not.toBeChecked();
      await blinders.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(blinders).toBeChecked();
      await page.screenshot({
        path: info.outputPath("appearance-settings.png"),
        animations: "disabled",
      });

      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      await page
        .getByRole("button", { name: /^Open Project Chat for / })
        .first()
        .click();
      await leaveRail(page);
      const opener = page.getByRole("button", { name: "View Inline capture enlarged" });
      const inline = opener.getByRole("img");
      const otherImage = page.getByRole("img", { name: "Top bar, light theme" });
      const shaded = "brightness(0.25)";
      await expect(inline).toHaveCSS("filter", shaded);
      await expect(otherImage).toHaveCSS("filter", shaded);

      // The same open chat follows the schedule when the clock changes.
      await page.clock.setFixedTime(new Date(2026, 0, 16, 6, 30));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await expect(inline).toHaveCSS("filter", "none");
      await expect(page.getByRole("button", { name: "Reveal image: Inline capture" })).toBeHidden();
      await page.clock.setFixedTime(new Date(2026, 0, 16, 18, 45));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(inline).toHaveCSS("filter", shaded);

      await page.screenshot({
        path: info.outputPath("blinders-transcript.png"),
        animations: "disabled",
      });

      // Both preview and reveal are available, and reveal follows the image into/out of its viewer.
      await opener.press("Enter");
      const viewer = page.getByRole("dialog", { name: "Inline capture", exact: true });
      const enlarged = viewer.getByRole("img", { name: "Inline capture" });
      await expect(enlarged).toHaveCSS("filter", shaded);
      await page.screenshot({
        path: info.outputPath("blinders-preview.png"),
        animations: "disabled",
      });
      await viewer.getByRole("button", { name: "Reveal image: Inline capture" }).press("Space");
      await expect(enlarged).toHaveCSS("filter", "none");
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      await expect(inline).toHaveCSS("filter", "none");
      await expect(otherImage).toHaveCSS("filter", shaded);
      await page.getByRole("button", { name: "Reveal image: Top bar, light theme" }).click();
      await expect(otherImage).toHaveCSS("filter", "none");

      // System-mode changes also drive protection. Composer attachments use the same policy.
      await openSettings(page);
      await page.getByRole("button", { name: /^Appearance/ }).click();
      await dynamic.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
      await expect(blinders).toBeChecked();
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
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
      await expect(brightAttachment).toHaveCSS("filter", shaded);
      await expect
        .poll(() => darkAttachment.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(1);
      await expect(darkAttachment).toHaveCSS("opacity", "1");
      await expect(darkAttachment).toHaveCSS("filter", "none");
      await expect(page.getByRole("button", { name: "Reveal image: dark.png" })).toHaveCount(0);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(brightAttachment).toHaveCSS("filter", "none");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(brightAttachment).toHaveCSS("filter", shaded);
      await page.getByRole("button", { name: "Reveal image: bright.png" }).click();
      await expect(brightAttachment).toHaveCSS("filter", "none");
      await page.getByRole("button", { name: "Remove bright.png" }).click();
      await expect(brightAttachment).toHaveCount(0);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
