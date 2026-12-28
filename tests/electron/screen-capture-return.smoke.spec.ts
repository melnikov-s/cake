import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { windowState } from "../fixtures/window-state";
import { createSessionInProject } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("capture handoff reveals and focuses Chat without leaving Browser or VS Code", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-capture-return-"));
  const project = join(root, "project");
  const userData = join(root, "user-data");
  const cakeHome = join(root, "cake-home");
  await Promise.all([
    mkdir(project),
    mkdir(userData),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(join(userData, "window-state.json"), windowState({ project }));
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        { path: project, name: "Capture return", addedAt: timestamp, lastOpenedAt: timestamp },
      ],
    }),
  );
  const app = await electron.launch({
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
    // Fake pixels/shortcut registration only; retain native overlay, RPC and renderer routing.
    // Never capture the user's desktop or show/focus a native test window.
    await app.evaluate(
      ({ desktopCapturer, nativeImage, screen, systemPreferences, globalShortcut }) => {
        const image = nativeImage.createFromBitmap(Buffer.alloc(800 * 600 * 4, 255), {
          width: 800,
          height: 600,
        });
        desktopCapturer.getSources = async () => [
          {
            id: "screen:fixture",
            name: "Fixture display",
            display_id: String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id),
            thumbnail: image,
            appIcon: null,
          },
        ];
        systemPreferences.getMediaAccessStatus = () => "granted";
        globalShortcut.register = (_accelerator, callback) => {
          Reflect.set(globalThis, "returnCaptureShortcut", callback);
          return true;
        };
        globalShortcut.unregister = () => {};
      },
    );
    const page = await app.firstWindow();
    await createSessionInProject(page, /^Capture return/);
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible();
    await composer.fill("Keep this unsent draft");
    await expect
      .poll(() => app.evaluate(() => typeof Reflect.get(globalThis, "returnCaptureShortcut")))
      .toBe("function");
    const openCapture = async () => {
      await app.evaluate(() => Reflect.get(globalThis, "returnCaptureShortcut")());
      // VS Code can create a webview concurrently; the next window is not necessarily capture.
      const captureWindow = () =>
        app.windows().find((window) => new URL(window.url()).searchParams.has("screenCapture"));
      await expect.poll(() => Boolean(captureWindow())).toBe(true);
      const overlay = captureWindow()!;
      await expect(overlay.getByRole("toolbar", { name: "Screen capture tools" })).toBeVisible();
      return overlay;
    };
    const press = async (overlay: Page, name: "Attach full display" | "Cancel") => {
      const closed = overlay.waitForEvent("close");
      // The click closes its own window, which can beat Playwright's confirmation of the click.
      await overlay
        .getByRole("button", { name, exact: true })
        .click()
        .catch((error: unknown) => {
          if (!overlay.isClosed()) throw error;
        });
      await closed;
    };
    let overlay = await openCapture();
    await press(overlay, "Attach full display");
    await expect(composer).toBeFocused();
    const expectedDraft = "Keep this unsent draft";
    const images = page.getByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ });
    await expect(images).toHaveCount(1);
    await images.first().click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    overlay = await openCapture();
    // Opening/canceling capture must not dismiss the captured fullscreen content.
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await press(overlay, "Cancel");
    await expect(page.getByRole("dialog")).toHaveCount(1);
    overlay = await openCapture();
    await press(overlay, "Attach full display");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(composer).toBeFocused();
    await composer.pressSequentially(" Ready to discuss");
    await expect(composer).toHaveValue(`${expectedDraft} Ready to discuss`);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await composer.fill(expectedDraft);
    let attachments = 2;
    for (const mode of ["Browser", "VS Code"] as const) {
      await page
        .getByRole("button", {
          name: mode === "Browser" ? "Browser" : "VS Code",
          exact: true,
        })
        .click();
      const workspace = page.getByRole("region", { name: `${mode} workspace` });
      await expect(workspace).toBeVisible();
      const tabs = page.getByRole("group", { name: "Companion content", exact: true });
      for (const tab of [/^(?:Project|All) Sessions\b/, /^To-dos\b/, /^Chat$/]) {
        await tabs.getByRole("button", { name: tab }).click();
        const overlay = await openCapture();
        await press(overlay, "Attach full display");
        await expect(workspace).toBeVisible();
        await expect(tabs.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(composer).toBeVisible();
        await expect(composer).toBeFocused();
        await expect(composer).toHaveValue(expectedDraft);
        await expect(
          page.getByRole("button", { name: /^View [a-z0-9]{3}\.png enlarged$/ }),
        ).toHaveCount(++attachments);
      }
    }
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
