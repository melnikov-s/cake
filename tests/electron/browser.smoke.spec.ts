import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";

import {
  openProjectChat,
  openProjectSettings,
  openSession,
  showCompanionSessions,
  showSessions,
} from "./fixtures/workspace-navigation";
import { withSystemClipboard } from "./clipboard-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const sessionId = "browser-smoke-session";
const otherSessionId = "browser-smoke-other-session";

test("Browser Mode embeds persistent Chromium, navigates, and attaches inspected elements", async () => {
  test.setTimeout(60_000);
  const { promise: firstOpenRequested, resolve: markFirstOpen } = Promise.withResolvers<void>();
  let holdFirstOpen = true;
  const server = createServer((request, response) => {
    if (request.url === "/" && holdFirstOpen) {
      holdFirstOpen = false;
      markFirstOpen();
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(
      `<!doctype html><html><head><title>${request.url === "/second" ? "Second page" : "Local app"}</title></head><body><main><button id="target">Save changes</button></main><script>document.cookie = "cakeBrowser=ready; path=/"</script></body></html>`,
    );
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Browser fixture server did not bind");
  const origin = `http://127.0.0.1:${address.port}`;

  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-browser-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const timestamp = new Date(0).toISOString();
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId, theme: "dark" }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  const persistedBrowserContext = `<cake-browser-attachment>${JSON.stringify({
    kind: "browser",
    name: "main#seeded",
    url: `${origin}/`,
    tagName: "main",
    selector: "main#seeded",
    outerHTML: '<main id="seeded">Fixture</main>',
    text: "Fixture",
  })}</cake-browser-attachment>`;
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      {
        type: "message",
        id: "user-1",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Prepare the local app" }],
          timestamp: 0,
        },
      },
      {
        type: "message",
        id: "assistant-1",
        parentId: "user-1",
        timestamp,
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: [
                "| Layer | Status |\n| - | - |\n| Browser | **Running** |",
                "The browser keeps running while fullscreen content is displayed. ".repeat(85),
              ].join("\n\n"),
            },
          ],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "fixture",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 1,
        },
      },
      // Keep this browser-persistence check at the history tail; startup scroll
      // ownership is covered by the transcript workflows, not this fixture.
      {
        type: "message",
        id: "user-2",
        parentId: "assistant-1",
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: `Test the app\n\n${persistedBrowserContext}` }],
          timestamp: 2,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );

  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-01-000Z_${otherSessionId}.jsonl`),
    [
      { type: "session", version: 3, id: otherSessionId, timestamp, cwd: project },
      {
        type: "message",
        id: "other-user-1",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Other browser fixture" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );

  const launch = () =>
    electron.launch({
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
  let application = await launch();

  try {
    const page = await application.firstWindow();
    await openSession(page, "Prepare the local app");
    await expect(page.getByRole("button", { name: "Browser", exact: true })).toBeVisible();
    await expect(page.getByText("main#seeded", { exact: true })).toBeVisible();
    await expect(page.getByText(/cake-browser-attachment/)).toHaveCount(0);
    await showSessions(page);
    // Warm both sessions so switching exercises the synchronous hydrated-session path.
    await page.locator(`.session-item[data-session-id="${otherSessionId}"]`).click();
    await expect(
      page.locator(".transcript article").getByText("Other browser fixture"),
    ).toBeVisible();
    await page.locator(`.session-item[data-session-id="${sessionId}"]`).click();
    await expect(
      page.locator(".transcript").getByRole("cell", { name: "Running", exact: true }),
    ).toBeVisible();
    // Configure the project through the actual controlled Settings input before
    // creating a page, so no external network is needed for startup verification.
    await openProjectSettings(application, page, /^Open Project Chat for project$/);
    const defaultUrl = page.getByRole("textbox", { name: "Home page" });
    await expect(defaultUrl).toHaveValue("");
    await defaultUrl.fill(origin);
    await expect(defaultUrl).toHaveValue(origin);
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const allContents = () =>
      application.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .map((contents) => contents.id)
          .sort(),
      );
    const initialContents = await allContents();
    await page.getByRole("button", { name: "Browser", exact: true }).click();
    await firstOpenRequested;
    expect(await allContents()).toHaveLength(initialContents.length + 1);
    await page.getByRole("button", { name: "Main", exact: true }).click();
    await expect.poll(allContents).toEqual(initialContents);

    await page.getByRole("button", { name: "Browser", exact: true }).click();
    const addressInput = page.getByLabel("Browser address");
    await expect(addressInput).toBeVisible();
    await expect(addressInput).toHaveValue(`${origin}/`);

    const workspace = page.getByRole("region", { name: "Browser workspace", exact: true });
    const chatToggle = page.locator('[data-slot="shell-workspace-toggle"]');
    const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(chatToggle).toHaveAccessibleName("Close Workspace");
    await chatToggle.click();
    await expect(composer).toBeHidden();
    await expect(chatToggle).toHaveAccessibleName("Open Workspace");
    await expect(chatToggle).toHaveAttribute("aria-expanded", "false");
    await chatToggle.click();
    await expect(composer).toBeVisible();
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Workspace", exact: true })).toBeHidden();
    await expect(rail.getByRole("button", { name: /^Browser sharing:/ })).toBeVisible();
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
    await page
      .getByRole("group", { name: "Companion content", exact: true })
      .getByRole("button", { name: /^(?:Project|All) Sessions\b/, exact: true })
      .click();
    await expect(page.locator(`.session-item[data-session-id="${sessionId}"]`)).toBeVisible();

    const browserState = (url: string) => () =>
      application.evaluate(async ({ webContents }, expectedUrl) => {
        const contents = webContents
          .getAllWebContents()
          .find((candidate) => candidate.getURL() === expectedUrl);
        if (!contents) return undefined;
        return contents.executeJavaScript(
          `({ title: document.title, cookie: document.cookie, text: document.querySelector("#target")?.textContent })`,
        );
      }, url);
    await expect.poll(browserState(`${origin}/`), { timeout: 20_000 }).toEqual({
      title: "Local app",
      cookie: "cakeBrowser=ready",
      text: "Save changes",
    });

    await addressInput.fill(`${origin}/second`);
    await addressInput.press("Enter");
    await expect.poll(browserState(`${origin}/second`)).toMatchObject({ title: "Second page" });
    await page.getByRole("button", { name: "Main", exact: true }).click();
    await openProjectSettings(application, page, /^Open Project Chat for project$/);
    await expect(defaultUrl).toHaveValue(origin);
    await defaultUrl.fill(`${origin}/changed-default`);
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Browser", exact: true }).click();
    await expect(addressInput).toHaveValue(`${origin}/second`);
    await expect.poll(browserState(`${origin}/second`)).toMatchObject({ title: "Second page" });

    const toggleTerminal = () =>
      application.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()
          ?.items.flatMap((entry) => entry.submenu?.items ?? [])
          .find((entry) => entry.label === "Toggle Terminal");
        if (!item) throw new Error("Toggle Terminal menu item missing");
        item.click({}, undefined);
      });
    const nativeBrowserBounds = () =>
      application.evaluate(({ BrowserWindow }, expectedUrl) => {
        return BrowserWindow.getAllWindows()
          .flatMap((window) => window.contentView.children)
          .find((child) => "webContents" in child && child.webContents.getURL() === expectedUrl)
          ?.getBounds();
      }, `${origin}/second`);
    const originalBounds = await nativeBrowserBounds();
    expect(originalBounds).toBeTruthy();
    const terminal = page.locator('section[aria-label="Terminal"]');
    const assertTerminalClearance = () =>
      expect
        .poll(async () => {
          const bounds = (await terminal.boundingBox())!;
          return (await nativeBrowserBounds())!.y - bounds.y - bounds.height;
        })
        .toBeGreaterThanOrEqual(0);
    await toggleTerminal();
    await expect(terminal).toHaveAttribute("aria-hidden", "false");
    await assertTerminalClearance();
    await terminal.locator(".xterm-screen:visible").click();
    await page.keyboard.type("printf CAKE_TERMINAL_ABOVE_BROWSER");
    await page.keyboard.press("Enter");
    await expect(terminal.locator(".xterm-rows:visible")).toContainText(
      "CAKE_TERMINAL_ABOVE_BROWSER",
    );
    const resize = page.getByRole("separator", { name: "Resize terminal" });
    await resize.focus();
    await page.keyboard.press("ArrowDown");
    await expect(resize).toHaveAttribute("aria-valuenow", "376");
    await assertTerminalClearance();
    await terminal.getByRole("button", { name: "Pin terminal to bottom" }).click();
    await expect
      .poll(async () => {
        const browser = (await nativeBrowserBounds())!;
        return browser.y + browser.height - (await terminal.boundingBox())!.y;
      })
      .toBeLessThanOrEqual(1);
    await terminal.getByRole("button", { name: "Move terminal to top" }).click();
    await assertTerminalClearance();
    await toggleTerminal();
    await expect.poll(nativeBrowserBounds).toEqual(originalBounds);
    await expect.poll(browserState(`${origin}/second`)).toMatchObject({
      title: "Second page",
      cookie: "cakeBrowser=ready",
    });

    const inspect = page.getByRole("button", { name: "Select an element" });
    await inspect.click();
    await expect(inspect).toHaveAttribute("aria-pressed", "true");

    const target = await application.evaluate(async ({ webContents }, expectedUrl) => {
      const contents = webContents
        .getAllWebContents()
        .find((candidate) => candidate.getURL() === expectedUrl);
      if (!contents) throw new Error("Browser contents not found");
      return contents.executeJavaScript(`(() => {
        const rect = document.querySelector("#target")?.getBoundingClientRect();
        return rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : undefined;
      })()`);
    }, `${origin}/second`);
    if (!target) throw new Error("Browser target has no bounds");
    await application.evaluate(
      ({ webContents }, input: { expectedUrl: string; target: { x: number; y: number } }) => {
        const contents = webContents
          .getAllWebContents()
          .find((candidate) => candidate.getURL() === input.expectedUrl);
        if (!contents) throw new Error("Browser contents not found");
        contents.sendInputEvent({ type: "mouseMove", ...input.target });
        contents.sendInputEvent({
          type: "mouseDown",
          button: "left",
          clickCount: 1,
          ...input.target,
        });
        contents.sendInputEvent({
          type: "mouseUp",
          button: "left",
          clickCount: 1,
          ...input.target,
        });
      },
      { expectedUrl: `${origin}/second`, target },
    );

    await expect(inspect).toHaveAttribute("aria-pressed", "false");
    await expect(
      page.locator(".workbench-composer").getByRole("button", { name: /#target/ }),
    ).toBeVisible();
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();

    const nativeBrowserVisible = () =>
      application.evaluate(({ BrowserWindow }, expectedUrl) => {
        const view = BrowserWindow.getAllWindows()
          .flatMap((window) => window.contentView.children)
          .find((child) => "webContents" in child && child.webContents.getURL() === expectedUrl);
        return view?.getVisible() ?? false;
      }, `${origin}/second`);
    await expect.poll(nativeBrowserVisible).toBe(true);
    const table = page.locator('.transcript [data-streamdown="table-wrapper"]');
    const tableActions = table.locator(":scope > div").first();
    const tableCopy = table.getByRole("button", { name: "Copy table", exact: true });
    const tableExpand = table.getByRole("button", { name: "View table fullscreen" });
    await expect(tableCopy).toHaveCount(1);
    await expect(tableExpand).toHaveCount(1);
    await composer.hover();
    await expect(tableActions).toHaveCSS("opacity", "1");
    await table.hover();
    await expect(tableActions).toHaveCSS("opacity", "1");
    await composer.hover();
    await expect(tableActions).toHaveCSS("opacity", "1");

    // Shared Markdown tables keep actions painted, including after pointer use.
    await table.hover();
    await withSystemClipboard(application, async () => {
      await tableCopy.click();
      await table.getByRole("button", { name: "Markdown", exact: true }).click();
    });
    await composer.hover();
    await expect(tableActions).toHaveCSS("opacity", "1");

    // Keyboard users can operate the same persistently visible controls.
    await tableExpand.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(tableCopy).toBeFocused();
    await expect(tableActions).toHaveCSS("opacity", "1");
    await composer.click();
    await expect(tableActions).toHaveCSS("opacity", "1");
    await table.hover();
    await tableExpand.click();
    const tableFullscreen = page.getByRole("dialog", { name: "Table", exact: true });
    await expect(tableFullscreen).toBeVisible();
    await expect.poll(nativeBrowserVisible).toBe(false);
    await page.keyboard.press("Escape");
    await expect(tableFullscreen).toHaveCount(0);
    await expect.poll(nativeBrowserVisible).toBe(true);
    await page.getByRole("button", { name: "View response fullscreen" }).click({ force: true });
    const reader = page.getByRole("dialog", { name: "Cake", exact: true });
    await expect(reader).toBeVisible();
    await expect.poll(nativeBrowserVisible).toBe(false);
    await reader.getByRole("button", { name: "View table fullscreen" }).click({ force: true });
    await expect(tableFullscreen).toBeVisible();
    await expect(tableFullscreen.locator('[data-streamdown="strong"]')).toHaveText("Running");
    expect(
      await tableFullscreen.evaluate((surface) => {
        const element = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        return Boolean(element && surface.contains(element));
      }),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(tableFullscreen).toHaveCount(0);
    await expect(reader).toBeVisible();
    await expect.poll(nativeBrowserVisible).toBe(false);
    await page.keyboard.press("Escape");
    await expect(reader).toHaveCount(0);
    await expect.poll(nativeBrowserVisible).toBe(true);
    await expect.poll(nativeBrowserBounds).toEqual(originalBounds);

    // Compare main's actual native visibility change with the first renderer
    // frame without the viewport, not the time Playwright finishes the click.
    const switchAway = async (navigate: () => Promise<void>) => {
      const native = await application.evaluateHandle(({ BrowserWindow }, url) => {
        const view = BrowserWindow.getAllWindows()
          .flatMap((window) => window.contentView.children)
          .find((child) => "webContents" in child && child.webContents.getURL() === url);
        if (!view?.getVisible()) throw new Error("Expected a visible browser");
        const timing = { hidden: 0 };
        const original = view.setVisible.bind(view);
        view.setVisible = (visible) => {
          original(visible);
          if (!view.getVisible()) {
            timing.hidden = Date.now();
            view.setVisible = original;
          }
        };
        return timing;
      }, `${origin}/second`);
      const renderer = await page.getByLabel("Browser viewport").evaluateHandle((viewport) => {
        const timing = { removed: 0, firstFrame: 0 };
        const observer = new MutationObserver(() => {
          if (viewport.isConnected) return;
          observer.disconnect();
          timing.removed = Date.now();
          requestAnimationFrame(() => {
            timing.firstFrame = Date.now();
          });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return timing;
      });
      await navigate();
      await expect.poll(() => renderer.evaluate((t) => t.firstFrame)).toBeGreaterThan(0);
      const { removed, firstFrame } = await renderer.jsonValue();
      const { hidden } = await native.jsonValue();
      console.log("Browser switch (ms)", { hidden, removed, firstFrame });
      expect(hidden).toBeGreaterThan(0);
      expect(hidden).toBeLessThanOrEqual(firstFrame);
      await native.dispose();
      await renderer.dispose();
    };

    await switchAway(() => openProjectChat(page, "project"));
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    await expect.poll(nativeBrowserVisible).toBe(false);
    await showSessions(page);
    await page.locator(`.session-item[data-session-id="${sessionId}"]`).click();
    await expect.poll(nativeBrowserVisible).toBe(true);

    await showCompanionSessions(page);
    await switchAway(() =>
      page.locator(`.session-item[data-session-id="${otherSessionId}"]`).click(),
    );
    await expect(
      page.locator(".transcript article").getByText("Other browser fixture"),
    ).toBeVisible();
    await expect(addressInput).toBeHidden();
    await expect.poll(nativeBrowserVisible).toBe(false);
    await showSessions(page);
    await page.locator(`.session-item[data-session-id="${sessionId}"]`).click();
    await expect(addressInput).toBeVisible();
    await expect.poll(nativeBrowserVisible).toBe(true);

    // A new window starts from the saved state, which the first one writes a few seconds late.
    await expect
      .poll(() => readFile(join(userData, "window-state.json"), "utf8"), { timeout: 10_000 })
      .toContain('"presentationMode":"browser"');

    // Local desktop mode intentionally permits explicitly reopening the same session in another
    // native window; the new owner can then navigate the transferred view.
    await application.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()
        ?.items.flatMap((entry) => entry.submenu?.items ?? [])
        .find((entry) => entry.label === "New Cake Window");
      if (!item) throw new Error("New Cake Window menu item missing");
      item.click({}, undefined);
    });
    await expect.poll(() => application.windows().length).toBe(3);
    const second = application
      .windows()
      .find((window) => window !== page && window.url().includes("index.html"));
    if (!second) throw new Error("Second desktop window missing");
    // New windows start in global Cake Chat; reopen the same Session there explicitly.
    await openSession(second, "Prepare the local app");
    await expect(
      second.locator(".transcript").getByRole("cell", { name: "Running", exact: true }),
    ).toBeVisible();
    // A window opens on the chat; the browser does not cover it until the reader asks for it.
    const secondAddress = second.getByLabel("Browser address");
    await expect(secondAddress).toHaveCount(0);
    await second.getByRole("button", { name: "Browser", exact: true }).click();
    await expect(secondAddress).toBeVisible();
    await secondAddress.fill(origin);
    await secondAddress.press("Enter");
    await expect.poll(browserState(`${origin}/`)).toMatchObject({ title: "Local app" });

    // Restart only this isolated smoke-test application, never the user's Cake.
    // Pages are process-local; the project default must be loaded from disk.
    await application.close();
    application = await launch();
    const restoredPage = await application.firstWindow();
    await openSession(restoredPage, "Prepare the local app");
    const restoredAddress = restoredPage.getByLabel("Browser address");
    await restoredPage.getByRole("button", { name: "Browser", exact: true }).click();
    await expect(restoredAddress).toHaveValue(`${origin}/changed-default`, { timeout: 20_000 });
    await restoredPage.getByRole("button", { name: "Close browser page", exact: true }).click();
    const closeConfirmation = restoredPage.getByRole("group", {
      name: "Close browser page confirmation",
    });
    await expect(closeConfirmation).toContainText("unsaved changes");
    await closeConfirmation.getByRole("button", { name: "Keep page" }).click();
    await expect(restoredAddress).toHaveValue(`${origin}/changed-default`);
    await restoredPage.getByRole("button", { name: "Close browser page", exact: true }).click();
    const screenshot = test.info().outputPath("browser-close-confirmation.png");
    await closeConfirmation.screenshot({ path: screenshot });
    await test
      .info()
      .attach("Close browser page confirmation", { path: screenshot, contentType: "image/png" });
    await closeConfirmation.getByRole("button", { name: "Close page", exact: true }).click();
    await expect(restoredAddress).toBeHidden();
    await expect.poll(browserState(`${origin}/changed-default`)).toBeUndefined();
    await openProjectSettings(application, restoredPage, /^Open Project Chat for project$/);
    await expect(restoredPage.getByRole("textbox", { name: "Home page" })).toHaveValue(
      `${origin}/changed-default`,
    );
  } finally {
    await application.close();
    server.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
