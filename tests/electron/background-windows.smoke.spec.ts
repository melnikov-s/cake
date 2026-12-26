import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
let root: string;
test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-background-"));
});
test.afterEach(() => rm(root, { recursive: true, force: true }));

const presentation = (application: ElectronApplication) =>
  application.evaluate(({ app, BrowserWindow }) => ({
    windows: BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      focused: window.isFocused(),
    })),
    dock: app.dock?.isVisible() ?? false,
  }));
const hiddenWindow = { visible: false, focused: false };

// Should the guard ever fail, these options keep the window transparent and unable to take focus.
const harmless = { width: 1, height: 1, opacity: 0, focusable: false };

test("a launched entry that is not Cake cannot show a window, even by leaving out show: false", async () => {
  const entry = join(root, "main.mjs");
  await writeFile(
    entry,
    `import { app, BrowserWindow } from "electron";
    app.setPath("userData", ${JSON.stringify(join(root, "user-data"))});
    app.whenReady().then(() => {
      new BrowserWindow(${JSON.stringify(harmless)}).loadURL("data:text/html,<title>Entry</title>");
    });`,
  );
  const application = await electron.launch({ args: [entry] });
  try {
    await application.firstWindow();
    expect(await presentation(application)).toEqual({ windows: [hiddenWindow], dock: false });

    // Playwright's own handle to Electron is guarded too.
    await application.evaluate(({ BrowserWindow }, options) => {
      new BrowserWindow(options);
    }, harmless);
    const unguarded = await application.evaluate(async ({ app, BrowserWindow }) => {
      // Has no native window, so an unguarded call fails here instead of showing one.
      const window: Electron.BrowserWindow = Object.create(BrowserWindow.prototype);
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      const calls: Record<string, () => void | Promise<void>> = {
        show: () => window.show(),
        showInactive: () => window.showInactive(),
        maximize: () => window.maximize(),
        restore: () => window.restore(),
        moveTop: () => window.moveTop(),
        setFullScreen: () => window.setFullScreen(true),
        fullScreen: () => {
          window.fullScreen = true;
        },
        setSimpleFullScreen: () => window.setSimpleFullScreen(true),
        simpleFullScreen: () => {
          window.simpleFullScreen = true;
        },
        setKiosk: () => window.setKiosk(true),
        kiosk: () => {
          window.kiosk = true;
        },
        openDevTools: () => contents.openDevTools({ mode: "bottom" }),
        appFocus: () => app.focus(),
        dockShow: () => app.dock?.show(),
      };
      const unguarded: string[] = [];
      for (const [name, call] of Object.entries(calls))
        try {
          await call();
          unguarded.push(name);
        } catch (error) {
          if (!String(error).includes("needs the user's permission"))
            unguarded.push(`${name}: ${String(error)}`);
        }
      BrowserWindow.getAllWindows()[0]!.focus();
      return unguarded;
    });
    expect(unguarded).toEqual(process.platform === "darwin" ? [] : ["dockShow"]);
    expect(await presentation(application)).toEqual({
      windows: [hiddenWindow, hiddenWindow],
      dock: false,
    });
  } finally {
    await application.close();
  }
});

test("Cake stays hidden without a test asking for it, and native UI answers as dismissed", async () => {
  test.setTimeout(60_000);
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: root,
      CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
      CAKE_HOME: join(root, "cake-home"),
      PI_CODING_AGENT_DIR: join(root, "cake-home", "pi"),
    },
  });
  try {
    const page = await application.firstWindow();
    await expect(
      page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    expect(await presentation(application)).toEqual({ windows: [hiddenWindow], dock: false });
    expect(
      await application.evaluate(async ({ dialog, Menu, Notification, shell }) => {
        new Notification({ title: "Not shown" }).show();
        await shell.openExternal("https://example.invalid/");
        await new Promise<void>((callback) =>
          Menu.buildFromTemplate([{ label: "Not shown" }]).popup({ callback }),
        );
        return {
          open: await dialog.showOpenDialog({}),
          message: await dialog.showMessageBox({
            message: "",
            buttons: ["Go", "Stop"],
            cancelId: 1,
          }),
        };
      }),
    ).toEqual({
      open: { canceled: true, filePaths: [] },
      message: { response: 1, checkboxChecked: false },
    });
    expect(await presentation(application)).toEqual({ windows: [hiddenWindow], dock: false });
  } finally {
    await application.close();
  }
});
