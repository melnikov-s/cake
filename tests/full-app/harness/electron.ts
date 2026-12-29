import { EventEmitter } from "node:events";

/**
 * Stands in for the `electron` module, the boundary between Cake and the operating system.
 * vitest.config.ts resolves `electron` to this file for tests/full-app only, so Cake's own main
 * process, preload script and window code run unchanged on top of it.
 *
 * What is not here throws and says so. A test that needs it belongs in an Electron spec, unless
 * it only asks what Cake told the system.
 */

const notFaked = (name: string): never => {
  throw new Error(
    `The full-app harness has no electron.${name}. Test it in an Electron spec, or add it to tests/full-app/harness/electron.ts if only Cake's call matters.`,
  );
};
const unavailable = (name: string) =>
  new Proxy(
    {},
    { get: (_target, key) => (typeof key === "string" ? notFaked(`${name}.${key}`) : undefined) },
  );

/** What Cake asked the system to do, and how the user answers. Reset before every start. */
export const system = {
  /** Shows the page of a window. The harness renders it in this test's document. */
  loadPage: undefined as
    | ((window: BrowserWindow, query: Record<string, string>) => void)
    | undefined,
  /** Sees every message on its way to the window. */
  onWindowMessage: undefined as ((message: unknown) => void) | undefined,
  /** Answers a native question. Without it, the user takes the safe answer. */
  answer: undefined as ((question: { message: string; detail?: string }) => number) | undefined,
  openedUrls: [] as string[],
  notifications: [] as { title: string; body: string }[],
  clipboard: [] as string[],
  /** Folders for the next open dialogs. Without one, the user cancels. */
  chosenFolders: [] as string[],
  /** Labels for the next native menus. Without one, the user dismisses the menu. */
  menuChoices: [] as string[],
};

export function resetSystem() {
  system.loadPage = undefined;
  system.onWindowMessage = undefined;
  system.answer = undefined;
  for (const list of [
    system.openedUrls,
    system.notifications,
    system.clipboard,
    system.chosenFolders,
    system.menuChoices,
  ])
    list.length = 0;
  for (const window of BrowserWindow.all) window.destroy();
  for (const emitter of [app, ipcMain, ipcRenderer, powerMonitor]) emitter.removeAllListeners();
  protocol.schemes.clear();
}

/** Electron copies every message between processes and delivers it later, in order. */
const deliver = (message: unknown, receive: (copy: unknown) => void) => {
  const copy = structuredClone(message);
  setImmediate(() => receive(copy));
};

class WebContents extends EventEmitter {
  private static nextId = 1;
  readonly id = WebContents.nextId++;
  readonly mainFrame = {
    url: "file:///cake/index.html",
    detached: false,
    osProcessId: process.pid,
    framesInSubtree: [] as never[],
    /** Cake only asks whether the window still responds. */
    executeJavaScript: async (_code: string) => undefined,
  };
  destroyed = false;
  isDestroyed = () => this.destroyed;
  isCrashed = () => false;
  isDevToolsOpened = () => false;
  getURL = () => this.mainFrame.url;
  getOSProcessId = () => process.pid;
  setWindowOpenHandler() {}
  send(channel: string, message: unknown) {
    if (this.destroyed) throw new Error("Object has been destroyed");
    system.onWindowMessage?.(message);
    deliver(message, (copy) => {
      if (!this.destroyed) ipcRenderer.emit(channel, {}, copy);
    });
  }
}

export class BrowserWindow extends EventEmitter {
  static readonly all = new Set<BrowserWindow>();
  static getAllWindows = () => [...BrowserWindow.all];
  static getFocusedWindow = () => [...BrowserWindow.all].at(-1) ?? null;
  static fromWebContents = (contents: WebContents) =>
    [...BrowserWindow.all].find((window) => window.webContents === contents) ?? null;
  private static nextId = 1;

  readonly id = BrowserWindow.nextId++;
  readonly webContents = new WebContents();
  readonly contentView = { children: [] as never[] };

  constructor() {
    super();
    BrowserWindow.all.add(this);
  }
  isDestroyed = () => !BrowserWindow.all.has(this);
  isMinimized = () => false;
  setWindowButtonPosition() {}
  async loadFile(_path: string, options?: { query?: Record<string, string> }) {
    system.loadPage?.(this, options?.query ?? {});
  }
  close() {
    let prevented = false;
    this.emit("close", { preventDefault: () => (prevented = true) });
    if (!prevented) this.destroy();
  }
  destroy() {
    if (!BrowserWindow.all.delete(this)) return;
    this.webContents.destroyed = true;
    this.webContents.emit("destroyed");
    this.emit("closed");
  }
}

export const ipcMain = new EventEmitter();
export const ipcRenderer = Object.assign(new EventEmitter(), {
  send(channel: string, message: unknown) {
    const sender = BrowserWindow.getFocusedWindow()?.webContents;
    if (!sender) return;
    deliver(message, (copy) => {
      ipcMain.emit(channel, { sender, senderFrame: sender.mainFrame }, copy);
    });
  },
});
export const contextBridge = {
  exposeInMainWorld: (name: string, api: unknown) => Object.assign(globalThis, { [name]: api }),
};

export const app = Object.assign(new EventEmitter(), {
  isPackaged: false,
  isReady: () => true,
  whenReady: () => Promise.resolve(),
  getVersion: () => "0.0.0",
  getAppMetrics: () => [],
  quit: () => {
    app.emit("before-quit", { preventDefault() {} });
  },
});

export const webContents = {
  getAllWebContents: () => BrowserWindow.getAllWindows().map((window) => window.webContents),
  fromId: (id: number) => webContents.getAllWebContents().find((contents) => contents.id === id),
};

interface MenuTemplateItem {
  readonly label?: string;
  readonly enabled?: boolean;
  readonly submenu?: unknown;
  click?(item: unknown, window: unknown, event: { triggeredByAccelerator: boolean }): void;
}
export class Menu {
  private static application: Menu | null = null;
  static setApplicationMenu(menu: Menu | null) {
    Menu.application = menu;
  }
  static getApplicationMenu = () => Menu.application;
  static buildFromTemplate = (template: readonly MenuTemplateItem[]) => new Menu(template);
  constructor(readonly items: readonly MenuTemplateItem[]) {}
  closePopup() {}
  popup(options: { window?: BrowserWindow; callback?(): void } = {}) {
    const label = system.menuChoices.shift();
    setImmediate(() => {
      const item = this.items.find((entry) => entry.label === label);
      if (label !== undefined && !item)
        throw new Error(
          `The native menu has no "${label}": ${this.items.map((entry) => entry.label)}`,
        );
      if (item?.enabled === false) throw new Error(`"${label}" is disabled in the native menu`);
      item?.click?.(item, options.window, { triggeredByAccelerator: false });
      options.callback?.();
    });
  }
}

/** Chooses an item in the menu bar, which works with and without a window. */
export function chooseFromMenuBar(menu: string, label: string) {
  const entries = Menu.getApplicationMenu()?.items.find((entry) => entry.label === menu)?.submenu;
  const item = Array.isArray(entries)
    ? (entries as MenuTemplateItem[]).find((entry) => entry.label === label)
    : undefined;
  if (!item?.click) throw new Error(`The menu bar has no ${menu} > ${label}`);
  item.click(item, BrowserWindow.getFocusedWindow() ?? undefined, {
    triggeredByAccelerator: false,
  });
}

export class Notification extends EventEmitter {
  static isSupported = () => true;
  constructor(private readonly content: { title: string; body: string }) {
    super();
  }
  show() {
    system.notifications.push({ title: this.content.title, body: this.content.body });
  }
  close() {}
}

const image = { isEmpty: () => true, setTemplateImage() {} };
export const nativeImage = { createFromPath: () => image, createFromBuffer: () => image };
export const clipboard = { writeText: async (text: string) => void system.clipboard.push(text) };
export const shell = { openExternal: async (url: string) => void system.openedUrls.push(url) };
export const dialog = {
  showOpenDialog: async () => {
    const folder = system.chosenFolders.shift();
    return { canceled: folder === undefined, filePaths: folder === undefined ? [] : [folder] };
  },
  /** Called with or without the window it belongs to. */
  showMessageBox: async (...args: { message: string; detail?: string; cancelId?: number }[]) => {
    const question = args.at(-1)!;
    return { response: system.answer?.(question) ?? question.cancelId ?? 0 };
  },
};
export const protocol = {
  schemes: new Map<string, unknown>(),
  handle: (scheme: string, handler: unknown) => protocol.schemes.set(scheme, handler),
};
export const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleTime: () => 0 });
export const powerSaveBlocker = { start: () => 1, stop: () => true };
export const globalShortcut = { register: () => true, unregister() {} };
/** Like a Mac without a keychain: Cake keeps such secrets in memory or refuses to save them. */
export const safeStorage = {
  isAsyncEncryptionAvailable: async () => false,
  getSelectedStorageBackend: () => "basic_text",
};

export const systemPreferences = unavailable("systemPreferences");
export const session = unavailable("session");
export const screen = unavailable("screen");
export const desktopCapturer = unavailable("desktopCapturer");
export const net = unavailable("net");
export class WebContentsView {
  constructor() {
    notFaked("WebContentsView");
  }
}
export class ClipboardItem {
  constructor() {
    notFaked("ClipboardItem");
  }
}
