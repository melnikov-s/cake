import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { seedSideChatTabs } from "../fixtures/side-chat-tabs";

const repository = resolve(import.meta.dirname, "../..");
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";

async function mark(overlay: Page, fromX: number, fromY: number, toX: number, toY: number) {
  const { x, y, width, height } = (await overlay.locator("canvas").boundingBox())!;
  await overlay.mouse.move(x + fromX * width, y + fromY * height);
  await overlay.mouse.down();
  await overlay.mouse.move(x + toX * width, y + toY * height, { steps: 5 });
  await overlay.mouse.up();
}

test("numbers screenshots across capture, navigation, rejection, retry, cancel and finish", async () => {
  test.setTimeout(90_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-capture-batch-"));
  const cakeHome = join(temporary, "cake");
  const userData = join(temporary, "user-data");
  const project = join(temporary, "project");
  await seedSideChatTabs(cakeHome, userData, project, "dark", 1);
  const app = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      ELECTRON_RENDERER_URL: "",
      CAKE_HOME: cakeHome,
      CAKE_ELECTRON_USER_DATA: userData,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    // Substitute the desktop still and global registration only. Exercise the real native
    // overlay, codecs, canvas export, attachment acknowledgement and composers without focus.
    await app.evaluate(
      ({ globalShortcut, desktopCapturer, nativeImage, screen, systemPreferences }) => {
        globalShortcut.register = (_accelerator, callback) => {
          Reflect.set(globalThis, "batchCaptureShortcut", callback);
          return true;
        };
        globalShortcut.unregister = () => {};
        systemPreferences.getMediaAccessStatus = () => "granted";
        const bitmap = Buffer.alloc(1600 * 1000 * 4);
        for (let i = 0; i < bitmap.length; i += 4) {
          const x = (i / 4) % 1600;
          const y = Math.floor(i / (4 * 1600));
          const card = ((x > 190 && x < 710) || (x > 890 && x < 1410)) && y > 290 && y < 720;
          const line = (x % 80 === 0 || y % 80 === 0) && !card;
          bitmap[i] = card ? 85 : line ? 60 : 49;
          bitmap[i + 1] = card ? 72 : line ? 47 : 39;
          bitmap[i + 2] = card ? 67 : line ? 40 : 32;
          bitmap[i + 3] = 255;
        }
        const thumbnail = nativeImage.createFromBitmap(bitmap, { width: 1600, height: 1000 });
        desktopCapturer.getSources = async () => [
          {
            id: "screen:fixture",
            name: "Fixture display",
            display_id: String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id),
            thumbnail,
            appIcon: null,
          },
        ];
      },
    );
    const page = await app.firstWindow();
    const projectChat = page.getByRole("button", {
      name: "Open Project Chat for Tab fixture",
      exact: true,
    });
    const globalChat = page.getByRole("button", { name: "Open Cake Chat", exact: true });
    const projectComposer = page.getByRole("combobox", {
      name: "Message Project Chat",
      exact: true,
    });
    const globalComposer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    const captures = page.getByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ });
    await projectChat.click();
    await projectComposer.fill("Original draft");
    await expect
      .poll(() => app.evaluate(() => typeof Reflect.get(globalThis, "batchCaptureShortcut")))
      .toBe("function");
    const begin = async () => {
      const opened = app.waitForEvent("window");
      await app.evaluate(() => Reflect.get(globalThis, "batchCaptureShortcut")());
      const overlay = await opened;
      await expect(overlay.getByRole("toolbar")).toBeVisible();
      await expect
        .poll(() => overlay.locator("canvas").evaluate((canvas: HTMLCanvasElement) => canvas.width))
        .toBe(1600);
      return overlay;
    };
    const toggle = (overlay: Page) =>
      overlay.getByRole("button", { name: "Open note after drawing" });
    const note = (overlay: Page) =>
      overlay.getByRole("textbox", { name: "Annotation comment", exact: true });
    const marker = (overlay: Page, number: number) =>
      overlay.getByRole("button", { name: `Edit annotation ${number}`, exact: true });
    const arrow = (overlay: Page) =>
      overlay.getByRole("button", { name: "Annotate", exact: true }).click();
    const menu = (overlay: Page) => overlay.getByRole("dialog", { name: "Screenshot destination" });
    const openMenu = (overlay: Page) =>
      overlay.getByRole("button", { name: "Screenshot destination" }).click();
    const cancel = (overlay: Page) =>
      overlay.getByRole("button", { name: "Cancel", exact: true }).click();
    const close = async (overlay: Page, action: () => Promise<void>) => {
      await Promise.all([
        overlay.waitForEvent("close"),
        action().catch((error: unknown) => {
          // The native window can close before the click result reaches Playwright.
          if (!overlay.isClosed() || !String(error).includes("has been closed")) throw error;
        }),
      ]);
      await expect.poll(() => app.windows().length).toBe(1);
    };
    const evidence = join(repository, ".visual-captures");
    await mkdir(evidence, { recursive: true });

    let overlay = await begin();
    await expect(toggle(overlay)).toHaveAttribute("aria-pressed", "true");
    await arrow(overlay);
    await mark(overlay, 0.3, 0.46, 0.41, 0.59);
    await expect(marker(overlay, 1)).toBeVisible();
    await expect(note(overlay)).toBeFocused();
    await note(overlay).fill("Check this boundary");
    await overlay.getByRole("button", { name: "Add annotation", exact: true }).click();
    await toggle(overlay).focus();
    await overlay.keyboard.press("Enter");
    await expect(toggle(overlay)).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(overlay)).toBeFocused();
    await mark(overlay, 0.59, 0.46, 0.72, 0.59);
    await expect(marker(overlay, 2)).toBeVisible();
    await expect(note(overlay)).toHaveCount(0);
    await marker(overlay, 2).click();
    await expect(note(overlay)).toBeFocused();
    await note(overlay).fill("Add spacing");
    await overlay.getByRole("button", { name: "Add annotation", exact: true }).click();
    await marker(overlay, 2).click();
    const details = overlay.getByRole("dialog", { name: "Annotation details" });
    await details.getByRole("button", { name: "Edit annotation", exact: true }).click();
    await details
      .getByRole("textbox", { name: "Edit annotation comment" })
      .fill("Increase spacing");
    await details.getByRole("button", { name: "Save annotation", exact: true }).click();
    await openMenu(overlay);
    const toolbarBounds = (await overlay.getByRole("toolbar").boundingBox())!;
    const menuBounds = (await menu(overlay).boundingBox())!;
    await overlay.screenshot({
      path: join(evidence, "capture-batch-toolbar-and-menu.png"),
      clip: {
        x: toolbarBounds.x - 8,
        y: toolbarBounds.y - 8,
        width: toolbarBounds.width + 16,
        height: menuBounds.y + menuBounds.height - toolbarBounds.y + 16,
      },
    });
    await close(overlay, () =>
      menu(overlay).getByRole("button", { name: "Attach & next" }).click(),
    );
    await expect(captures).toHaveCount(1);
    await expect(projectComposer).toHaveValue(
      /Original draft\n\n\w{3}\.png\n1\. Check this boundary\n2\. Increase spacing$/,
    );

    await globalChat.click();
    await globalComposer.fill("Unrelated draft");
    overlay = await begin();
    await expect(toggle(overlay)).toHaveAttribute("aria-pressed", "false");
    await arrow(overlay);
    await mark(overlay, 0.31, 0.46, 0.42, 0.59);
    await expect(marker(overlay, 3)).toBeVisible();
    await close(overlay, () => cancel(overlay));
    await expect(globalComposer).toHaveValue("Unrelated draft");
    await expect(captures).toHaveCount(0);

    overlay = await begin();
    await arrow(overlay);
    await mark(overlay, 0.31, 0.46, 0.42, 0.59);
    await expect(marker(overlay, 3)).toBeVisible();
    await mark(overlay, 0.6, 0.46, 0.72, 0.59);
    await expect(marker(overlay, 4)).toBeVisible();
    await expect(note(overlay)).toHaveCount(0);
    await openMenu(overlay);
    await expect(menu(overlay).getByText("Batch destination: Tab fixture")).toBeVisible();
    await close(overlay, () =>
      menu(overlay).getByRole("button", { name: "Attach & next" }).click(),
    );
    await expect(globalComposer).toHaveValue("Unrelated draft");
    await expect(captures).toHaveCount(0);
    await projectChat.click();
    await expect(captures).toHaveCount(2);
    await expect(projectComposer).toHaveValue(/3\. \(No text\)\n4\. \(No text\)$/);
    await page.screenshot({ path: join(evidence, "capture-batch-composer.png"), scale: "css" });
    for (const [index, name] of ["first", "second"].entries()) {
      const prefix = "data:image/png;base64,";
      const source = await captures.nth(index).locator("img").getAttribute("src");
      if (!source?.startsWith(prefix)) throw new Error("Missing composed screenshot PNG");
      await writeFile(
        join(evidence, `capture-batch-${name}.png`),
        Buffer.from(source.slice(prefix.length), "base64"),
      );
    }

    await projectComposer.evaluate((input, base64) => {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      const clipboardData = new DataTransfer();
      for (let i = 0; i < 18; i++)
        clipboardData.items.add(new File([bytes], `filler-${i}.png`, { type: "image/png" }));
      input.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
      );
    }, pixel);
    await expect(page.getByRole("button", { name: /^Remove filler-/ })).toHaveCount(18);
    await globalChat.click();
    await globalComposer.click();
    overlay = await begin();
    await arrow(overlay);
    await mark(overlay, 0.31, 0.46, 0.42, 0.59);
    await openMenu(overlay);
    await menu(overlay).getByRole("button", { name: "Attach & finish" }).click();
    await expect(
      overlay.getByText("The destination draft already has 20 attachments."),
    ).toBeVisible();
    await expect(marker(overlay, 5)).toBeVisible();
    await projectChat.click();
    await expect(captures).toHaveCount(2);
    // Keyboard-activate the fixture tile: rows of 20 images can clip in a short composer.
    await page.getByRole("button", { name: "Remove filler-0.png", exact: true }).press("Enter");
    await expect(page.getByRole("button", { name: /^Remove filler-/ })).toHaveCount(17);
    await globalChat.click();
    await close(overlay, () =>
      menu(overlay).getByRole("button", { name: "Attach & finish" }).click(),
    );
    await expect(projectComposer).toHaveValue(/5\. \(No text\)$/);
    await expect(captures).toHaveCount(3);

    await globalChat.click();
    await globalComposer.click();
    overlay = await begin();
    await arrow(overlay);
    await mark(overlay, 0.31, 0.46, 0.42, 0.59);
    await expect(marker(overlay, 1)).toBeVisible();
    await close(overlay, () => cancel(overlay));
    await expect(globalComposer).toHaveValue("Unrelated draft");
    await expect(captures).toHaveCount(0);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused()),
      ),
    ).toBe(true);
  } finally {
    await app.close();
    await rm(temporary, { recursive: true, force: true });
  }
});
