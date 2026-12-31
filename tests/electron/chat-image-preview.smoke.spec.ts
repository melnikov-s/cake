import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { windowState } from "../fixtures/window-state";
import { readClipboardImage, withSystemClipboard } from "./clipboard-harness";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { createSessionInProject } from "./fixtures/workspace-navigation";
import { expectPresentationFitsRail } from "./artifact-layout-assertions";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("opens attached images fullscreen from the uniform composer tile and from the transcript", async () => {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-chat-image-preview-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "system" }));
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      ...fixtureDefaultPreset(),
      projects: [
        {
          path: project,
          name: "project",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  const server = await startFixtureModelServer({
    assistant: () => fixtureTextReply("Received the image."),
  });
  await writeFixtureModels(cakeHome, { baseUrl: server.baseUrl, input: ["text", "image"] });
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const assertCopiedPixels = async () => {
      const copied = await readClipboardImage(application);
      expect(copied.size).toEqual({ width: 320, height: 20 });
      expect(Buffer.from(copied.pixels, "base64").every((byte) => byte === 255)).toBe(true);
      expect(copied.text).toBe("");
    };
    const clearClipboard = () =>
      application.evaluate(({ clipboard }) => clipboard.writeText("not image pixels"));
    const page = await application.firstWindow();
    // Launch starts in global Cake Chat; stage a new Session in the Project explicitly.
    await createSessionInProject(page, /^project(?: |$)/i);
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible();
    const imageData = await application.evaluate(({ nativeImage }) =>
      nativeImage
        .createFromBitmap(Buffer.alloc(320 * 20 * 4, 255), { width: 320, height: 20 })
        .toPNG()
        .toString("base64"),
    );
    const pasteImage = () =>
      composer.evaluate((element, data) => {
        const clipboard = new DataTransfer();
        clipboard.items.add(
          new File(
            [Uint8Array.from(atob(data), (character) => character.charCodeAt(0))],
            "wide.png",
            { type: "image/png" },
          ),
        );
        element.dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData: clipboard,
          }),
        );
      }, imageData);
    await pasteImage();
    const preview = page.getByRole("button", { name: "View wide.png enlarged" });
    await expect(preview).toBeVisible();
    const tile = preview.locator("..");
    const bounds = (await tile.boundingBox())!;
    expect(bounds).toMatchObject({ width: 72, height: 48 });
    const thumbnail = preview.getByRole("img", { name: "wide.png", exact: true });
    await expect(thumbnail).toBeVisible();
    await expect(thumbnail).toHaveAttribute("src", `data:image/png;base64,${imageData}`);
    await expect
      .poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(320);
    // Right-clicking a pasted preview copies pixels directly, without opening fullscreen.
    await withSystemClipboard(application, async () => {
      await clearClipboard();
      await thumbnail.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Copy image" }).click();
      await expect
        .poll(() => application.evaluate(({ clipboard }) => clipboard.has("image/png")))
        .toBe(true);
      await assertCopiedPixels();
    });
    await expect(page.getByRole("dialog", { name: "wide.png", exact: true })).toHaveCount(0);
    // The whole tile is the preview action, not just the thumbnail.
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height - 8);
    const fullscreen = page.getByRole("dialog", { name: "wide.png", exact: true });
    await expect(fullscreen).toBeVisible({ timeout: 3_000 });
    // Fullscreen readers fill the shell beside the always-visible project rail (582d0fc7).
    await expectPresentationFitsRail(page, fullscreen);
    await expect(fullscreen.locator("img")).toHaveAttribute(
      "src",
      `data:image/png;base64,${imageData}`,
    );
    await withSystemClipboard(application, async () => {
      await clearClipboard();
      await fullscreen.getByRole("button", { name: "Copy image", exact: true }).click();
      await expect(fullscreen.getByRole("button", { name: "Copied image" })).toBeVisible();
      await assertCopiedPixels();
    });
    await page.keyboard.press("Escape");
    await expect(fullscreen).toHaveCount(0);
    await expect(preview).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(fullscreen).toBeVisible();
    await fullscreen.getByRole("button", { name: "Exit fullscreen wide.png" }).click();
    await expect(preview).toBeFocused();

    // Removing an image must not accidentally open its preview.
    await page.getByRole("button", { name: "Remove wide.png" }).click();
    await expect(preview).toHaveCount(0);
    await expect(fullscreen).toHaveCount(0);

    // Paste again and send, to exercise the transcript.
    await pasteImage();
    await composer.click();
    await page.keyboard.type("Inspect this image");
    await expect(composer).toHaveValue("Inspect this image");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(composer).toHaveValue("");
    // A rejected request removes the optimistic message and its context menu.
    // Exercise the actual sent image after the provider acknowledges this turn.
    const transcript = page.locator(".transcript");
    await expect(transcript.getByText("Received the image.", { exact: true })).toBeVisible();
    await expect(transcript.getByText("Inspect this image", { exact: true })).toBeVisible();
    const sentImage = transcript.getByRole("img", { name: "wide.png", exact: true });
    await expect
      .poll(() => sentImage.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(320);
    await withSystemClipboard(application, async () => {
      await clearClipboard();
      await sentImage.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Copy image" }).click();
      await expect
        .poll(() => application.evaluate(({ clipboard }) => clipboard.has("image/png")))
        .toBe(true);
      await assertCopiedPixels();
    });
    await preview.click();
    await expect(fullscreen).toBeVisible();
    await fullscreen.getByRole("button", { name: "Exit fullscreen wide.png" }).click();
    await expect(fullscreen).toHaveCount(0);
  } finally {
    await application.close();
    await server.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
