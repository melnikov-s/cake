import { createRequire, Module, registerHooks } from "node:module";
import {
  app,
  BaseWindow,
  BrowserWindow,
  dialog,
  Menu,
  Notification,
  shell,
  WebContentsView,
  type BrowserWindowConstructorOptions,
} from "electron";

const moduleUrl = "cake-background:electron";
const installedKey = "cakeBackgroundElectron";

function refuse(call: string): never {
  throw new Error(
    `${call} would put Cake on the user's screen, and automated runs stay in the background. ` +
      "Read isVisible()/isFocused() or take a hidden capture instead. A test that must show a window " +
      "needs the user's permission: see docs/development/electron-testing.md.",
  );
}

/** Product code may ask for native UI in any run. Answer as a user who dismissed it. */
function suppress(call: string) {
  console.info("[cake:background] suppressed", JSON.stringify({ call }));
}

function useOffscreen() {
  return process.platform === "linux" && process.env.CAKE_ELECTRON_OFFSCREEN === "1";
}

function hidden<Window extends typeof BaseWindow | typeof BrowserWindow>(constructor: Window) {
  const proxy: Window = new Proxy(constructor, {
    construct(target, [options]: [BrowserWindowConstructorOptions?], newTarget) {
      const hiddenOptions = { ...options, show: false, fullscreen: false, kiosk: false };
      // Hidden X11 windows under Xvfb don't reliably paint for Playwright screenshots.
      if (
        useOffscreen() &&
        constructor === BrowserWindow &&
        // Native widget review already specifies its own offscreen device scale.
        options?.webPreferences?.offscreen === undefined
      )
        hiddenOptions.webPreferences = { ...options?.webPreferences, offscreen: true };
      return Reflect.construct(target, [hiddenOptions], newTarget === proxy ? target : newTarget);
    },
  });
  return proxy;
}

// Only CDP screenshot tests need the embedded browser's own offscreen
// compositor. Other tests capture the native child at its actual view bounds.
function backgroundView() {
  if (!useOffscreen() || process.env.CAKE_ELECTRON_OFFSCREEN_BROWSER !== "1")
    return WebContentsView;
  return new Proxy(WebContentsView, {
    construct(target, [options]: [Electron.WebContentsViewConstructorOptions?], newTarget) {
      const webPreferences = {
        backgroundThrottling: false,
        offscreen: true,
        ...options?.webPreferences,
      };
      return Reflect.construct(target, [{ ...options, webPreferences }], newTarget);
    },
  });
}

function refuseVisibleWindows() {
  const window = BaseWindow.prototype;
  for (const call of [
    "show",
    "showInactive",
    "maximize",
    "restore",
    "moveTop",
    "moveAbove",
    "previewFile",
  ] as const)
    window[call] = () => refuse(`BrowserWindow.${call}()`);
  for (const [call, property] of [
    ["setFullScreen", "fullScreen"],
    ["setSimpleFullScreen", "simpleFullScreen"],
    ["setKiosk", "kiosk"],
  ] as const) {
    const original = window[call];
    const guarded = function (this: BaseWindow, enabled: boolean) {
      if (enabled) refuse(`BrowserWindow.${call}(true)`);
      original.call(this, enabled);
    };
    window[call] = guarded;
    // The property's native setter does not go through the method.
    Object.defineProperty(window, property, {
      ...Object.getOwnPropertyDescriptor(window, property),
      set: guarded,
    });
  }
  app.on("web-contents-created", (_event, contents) => {
    // Only a caller-owned window keeps DevTools hidden; Electron shows the one it creates.
    let hosted = false;
    const setHost = contents.setDevToolsWebContents.bind(contents);
    const open = contents.openDevTools.bind(contents);
    contents.setDevToolsWebContents = (host) => {
      hosted = true;
      setHost(host);
    };
    contents.openDevTools = (options) => (hosted ? open(options) : refuse("openDevTools()"));
  });
}

function refuseActivation() {
  app.focus = () => refuse("app.focus()");
  if (process.platform !== "darwin") return;
  // Before Electron is ready, so the Dock does not show an icon for the whole startup.
  app.setActivationPolicy("accessory");
  app.show = () => refuse("app.show()");
  app.setActivationPolicy = (policy) => {
    if (policy === "regular") refuse('app.setActivationPolicy("regular")');
  };
  if (!app.dock) return;
  app.dock.show = async () => refuse("app.dock.show()");
  app.dock.bounce = () => refuse("app.dock.bounce()");
}

function suppressNativeUi() {
  Menu.prototype.popup = (options) => {
    suppress("Menu.popup");
    setImmediate(() => options?.callback?.());
  };
  Notification.prototype.show = () => suppress("Notification.show");
  dialog.showErrorBox = (title, content) => {
    suppress("dialog.showErrorBox");
    console.error(`[cake:background] ${title}: ${content}`);
  };
  dialog.showOpenDialog = async () => {
    suppress("dialog.showOpenDialog");
    return { canceled: true, filePaths: [] };
  };
  dialog.showOpenDialogSync = () => {
    suppress("dialog.showOpenDialogSync");
    return undefined;
  };
  dialog.showSaveDialog = async () => {
    suppress("dialog.showSaveDialog");
    return { canceled: true, filePath: "" };
  };
  dialog.showSaveDialogSync = () => {
    suppress("dialog.showSaveDialogSync");
    return "";
  };
  const cancelled = (
    first: BaseWindow | Electron.MessageBoxOptions,
    second?: Electron.MessageBoxOptions,
  ) => {
    suppress("dialog.showMessageBox");
    return (second ?? (first instanceof BaseWindow ? undefined : first))?.cancelId ?? 0;
  };
  dialog.showMessageBox = async (
    first: BaseWindow | Electron.MessageBoxOptions,
    second?: Electron.MessageBoxOptions,
  ) => ({ response: cancelled(first, second), checkboxChecked: false });
  dialog.showMessageBoxSync = (
    first: BaseWindow | Electron.MessageBoxOptions,
    second?: Electron.MessageBoxOptions,
  ) => cancelled(first, second);
  shell.openExternal = async () => suppress("shell.openExternal");
  shell.openPath = async () => {
    suppress("shell.openPath");
    return "";
  };
  shell.showItemInFolder = () => suppress("shell.showItemInFolder");
}

/**
 * Electron's exports are read-only, so later importers get a copy whose window constructors
 * force `show: false`. `require` and Playwright's evaluate read the module cache; ESM imports
 * bypass that cache and need the hook.
 */
function hideNewWindows() {
  const require = createRequire(import.meta.url);
  const exports = Object.defineProperties(
    {},
    {
      ...Object.getOwnPropertyDescriptors(require("electron")),
      BaseWindow: { enumerable: true, value: hidden(BaseWindow) },
      BrowserWindow: { enumerable: true, value: hidden(BrowserWindow) },
      WebContentsView: { enumerable: true, value: backgroundView() },
    },
  );
  for (const name of ["electron", "electron/main"]) {
    const replacement = new Module(name);
    replacement.filename = name;
    replacement.loaded = true;
    replacement.exports = exports;
    require.cache[name] = replacement;
  }
  const source = [
    'import { createRequire } from "node:module";',
    `const electron = createRequire(${JSON.stringify(import.meta.url)})("electron");`,
    "export default electron;",
    ...Object.keys(exports).map((name) => `export const ${name} = electron.${name};`),
  ].join("\n");
  registerHooks({
    resolve(specifier, context, next) {
      return (specifier === "electron" || specifier === "electron/main") &&
        context.conditions.includes("import")
        ? { url: moduleUrl, format: "module", shortCircuit: true }
        : next(specifier, context);
    },
    load(url, context, next) {
      return url === moduleUrl
        ? { format: "module", source, shortCircuit: true }
        : next(url, context);
    },
  });
}

/**
 * Keeps an automated Electron process off the user's screen: no visible window, Dock icon,
 * focus or native UI. Run it before anything else imports Electron.
 */
export function keepElectronInBackground() {
  if (installedKey in globalThis) return;
  Object.assign(globalThis, { [installedKey]: true });
  refuseVisibleWindows();
  refuseActivation();
  suppressNativeUi();
  hideNewWindows();
}

/** The launcher sets both variables; `foreground` launches are the only exception. */
export function runsInBackground(env: NodeJS.ProcessEnv) {
  return env.CAKE_ELECTRON_SMOKE === "1" && env.CAKE_ELECTRON_FOREGROUND_TESTS !== "1";
}
