import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";
import { EventEmitter } from "node:events";
import { ConfigProvider } from "effect";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import type { Menu, MenuItemConstructorOptions, PopupOptions } from "electron";
import { afterEach, describe, expect, vi } from "vitest";
import {
  cakeRpcSuccessSchemas,
  type CakeEvent,
} from "../../../../src/contracts/application/cake-rpc-contract";
import { decodeArtifactLineageId } from "../../../../src/contracts/artifacts/artifact-lineage";
import { ClientEvents } from "../../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../../src/services/clients/ClientEventsLive";
import { ClientWorkspaces } from "../../../../src/services/clients/ClientWorkspaces";
import { ClientWorkspacesLive } from "../../../../src/services/clients/ClientWorkspacesLive";
import { coordinatorError } from "../../../../src/services/renderer-requests/RendererRequestError";
import { Electron } from "../../../../src/services/electron/Electron";
import {
  type ElectronLiveOptions,
  makeElectronLive,
} from "../../../../src/services/electron/ElectronLive";

const native = vi.hoisted(() => ({
  power: new Map<string, () => void>(),
  template: [] as MenuItemConstructorOptions[],
  applicationMenu: null as Menu | null,
  destroyed: false,
  /** Of the next window. */
  ids: { window: 1, contents: 42 },
  windowShows: [] as (boolean | undefined)[],
  activations: [] as string[],
  confirm: vi.fn(async () => ({ response: 0 })),
  flushes: 0,
  fromId: vi.fn(() => undefined as unknown),
  fromWebContents: vi.fn(() => undefined as unknown),
  popup: vi.fn<(options: PopupOptions) => void>(),
  closePopup: vi.fn(),
  openHandler: vi.fn(),
  replaceMisspelling: vi.fn(),
  menuIcon: vi.fn(() => ({ setTemplateImage: vi.fn() })),
  writeText: vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined),
  decodeImage: vi.fn(),
  writeClipboard: vi
    .fn<(items: { data: Record<string, Blob | string> }[]) => Promise<void>>()
    .mockResolvedValue(undefined),
}));
vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    id = native.ids.window;
    webContents = Object.assign(new EventEmitter(), {
      id: native.ids.contents,
      setWindowOpenHandler: native.openHandler,
      replaceMisspelling: native.replaceMisspelling,
      getURL: () => "file:///index.html",
      isDestroyed: () => native.destroyed,
    });
    constructor(options: { show?: boolean }) {
      super();
      native.windowShows.push(options.show);
    }
    static getFocusedWindow() {
      return undefined;
    }
    static fromWebContents() {
      return native.fromWebContents();
    }
    isMinimized() {
      return true;
    }
    restore() {
      native.activations.push("restore");
    }
    focus() {
      native.activations.push("focus");
    }
    loadFile() {
      return Promise.resolve();
    }
    loadURL() {
      return Promise.resolve();
    }
    isDestroyed() {
      return native.destroyed;
    }
    close() {
      let prevented = false;
      this.emit("close", {
        preventDefault: () => {
          prevented = true;
        },
      });
      if (!prevented) this.destroy();
    }
    destroy() {
      native.destroyed = true;
      this.emit("closed");
    }
  },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => {
      native.template = template;
      let onClose: PopupOptions["callback"];
      return {
        getMenuItemById: (id: string) => {
          const item = template
            .flatMap((entry) => (Array.isArray(entry.submenu) ? entry.submenu : []))
            .find((entry) => entry.id === id);
          // Like Electron, a built item does not accept another accelerator.
          return item
            ? Object.defineProperty({}, "accelerator", { value: item.accelerator })
            : null;
        },
        popup: (options: PopupOptions) => {
          onClose = options.callback;
          native.popup(options);
        },
        closePopup: () => {
          native.closePopup();
          onClose?.();
        },
      };
    },
    setApplicationMenu: (menu: Menu) => {
      native.applicationMenu = menu;
    },
    getApplicationMenu: () => native.applicationMenu,
  },
  nativeImage: { createFromDataURL: native.decodeImage, createFromBuffer: native.menuIcon },
  clipboard: { write: native.writeClipboard, writeText: native.writeText },
  ClipboardItem: class {
    constructor(readonly data: Record<string, Blob | string>) {}
  },
  dialog: { showMessageBox: native.confirm },
  Notification: {},
  powerMonitor: {
    on: (event: string, listener: () => void) => native.power.set(event, listener),
    removeListener: (event: string) => native.power.delete(event),
  },
  shell: {},
  webContents: { fromId: native.fromId },
}));

const options: ElectronLiveOptions = {
  application: Object.assign(Object.create(null), { on: () => {}, removeListener: () => {} }),
  cakeIconPath: "/icon.png",
  annotationMenuIconPath: new URL("../../../../src/assets/menu-annotation.png", import.meta.url)
    .pathname,
  chatMenuIconPath: new URL("../../../../src/assets/menu-chat.png", import.meta.url).pathname,
  preloadPath: "/preload.js",
  rendererPath: "/index.html",
};
const Clients = Layer.mergeAll(ClientConnectionsLive, ClientEventsLive, ClientWorkspacesLive);
const live = makeElectronLive(options).pipe(Layer.provideMerge(Clients));

const background = Layer.build(live).pipe(
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ CAKE_ELECTRON_SMOKE: "1" }))),
);

afterEach(() => {
  native.ids = { window: 1, contents: 42 };
  native.fromId.mockReset();
  native.fromWebContents.mockReset();
  native.popup.mockReset();
  native.closePopup.mockReset();
  native.openHandler.mockReset();
  native.replaceMisspelling.mockReset();
  native.menuIcon.mockClear();
  native.writeText.mockReset().mockResolvedValue(undefined);
  native.decodeImage.mockReset();
  native.writeClipboard.mockReset().mockResolvedValue(undefined);
});

const windowLifecycle = {
  flushWindowState: () => Effect.succeed({}),
  onWindowCloseRequested: () => {},
  backToAgentForWindow: () => false,
  onWindowClosed: () => {},
  allowProjectPath: () => Effect.void,
};

describe("ElectronLive client state", () => {
  it.effect.each(
    (["link", "project", "session"] as const).flatMap((source) =>
      [false, true].map((rejected) => ({ source, rejected })),
    ),
  )(
    "$source copy handles clipboard rejection=$rejected without returning a Promise",
    ({ source, rejected }) =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const events = Context.get(context, ClientEvents);
        const received = yield* Queue.unbounded<CakeEvent>();
        yield* events.application(1).pipe(
          Stream.runForEach((event) => Queue.offer(received, event)),
          Effect.forkScoped,
        );
        yield* Queue.take(received);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        native.fromId.mockReturnValue(owner.webContents);
        native.fromWebContents.mockReturnValue(owner);
        if (rejected) native.writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
        const label =
          source === "link"
            ? "Copy Link"
            : source === "project"
              ? "Copy Project Path"
              : "Copy Session ID";
        const text =
          source === "link"
            ? "https://example.com/link"
            : source === "project"
              ? "/project"
              : "00000000-0000-7000-8000-0000feedbeef";
        const copied = source === "session" ? "feedbeef" : text;
        native.popup.mockImplementation(({ callback }) => {
          const item = native.template.find((entry) => entry.label === label);
          if (!item?.click) throw new Error(`Missing ${label}`);
          expect(Reflect.apply(item.click, undefined, [])).toBeUndefined();
          callback?.();
        });
        if (source === "link") {
          owner.webContents.emit("context-menu", {}, { linkURL: text });
        } else if (source === "project") {
          expect(
            yield* electron.showProjectContextMenu(1, {
              path: text,
              x: 24,
              y: 48,
              sessionSort: "date",
              resolvedWorktreeCount: 0,
            }),
          ).toEqual({ action: undefined });
        } else {
          expect(
            yield* electron.showSessionContextMenu(1, {
              sessionId: text,
              x: 24,
              y: 48,
              resolved: false,
            }),
          ).toEqual({ action: undefined });
        }
        expect(native.writeText).toHaveBeenCalledExactlyOnceWith(copied);
        if (rejected) {
          expect(yield* Queue.take(received)).toEqual({
            type: "notification",
            title: "Could not copy to clipboard",
            message: "Clipboard unavailable",
            tone: "error",
          });
        } else {
          yield* Effect.promise(() => native.writeText.mock.results[0]!.value);
          expect(yield* Queue.size(received)).toBe(0);
        }
      }),
  );

  it.effect(
    "native edit menus preserve spelling/edit roles while content guards deny foreign navigation",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        const params = {
          isEditable: true,
          selectionText: "word",
          misspelledWord: "wrod",
          spellcheckEnabled: true,
          dictionarySuggestions: ["word", "rod", "wood", "road", "row", "sixth"],
          editFlags: { canCut: true, canCopy: false, canPaste: true },
        };
        vi.useFakeTimers();
        try {
          owner.webContents.emit("context-menu", {}, params);
          // An editable's generic menu waits briefly for a late composer request.
          expect(native.popup).not.toHaveBeenCalled();
          vi.advanceTimersByTime(150);
        } finally {
          vi.useRealTimers();
        }
        expect(native.popup).toHaveBeenCalledOnce();
        expect(native.template.filter((item) => item.label).map((item) => item.label)).toEqual(
          params.dictionarySuggestions.slice(0, 5),
        );
        const suggestion = native.template[0];
        if (!suggestion?.click) throw new Error("Missing spelling suggestion");
        Reflect.apply(suggestion.click, undefined, []);
        expect(native.replaceMisspelling).toHaveBeenCalledExactlyOnceWith("word");
        expect(native.template.filter((item) => item.role)).toEqual([
          { role: "cut", enabled: true },
          { role: "copy", enabled: false },
          { role: "paste", enabled: true },
          { role: "selectAll" },
        ]);
        const preventDefault = vi.fn();
        owner.webContents.emit("will-navigate", { preventDefault }, "https://example.com");
        expect(preventDefault).toHaveBeenCalledOnce();
        owner.webContents.emit("will-navigate", { preventDefault }, "file:///index.html");
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(native.openHandler.mock.calls[0]?.[0]()).toEqual({ action: "deny" });
      }),
  );

  it.effect(
    "stopping the adapter closes the outstanding session popup and resolves dismissal once",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        native.fromId.mockReturnValue(owner.webContents);
        native.fromWebContents.mockReturnValue(owner);
        const opened = yield* Queue.unbounded<void>();
        native.popup.mockImplementation(() => {
          Queue.offerUnsafe(opened, undefined);
        });
        const showing = yield* electron
          .showSessionContextMenu(1, {
            sessionId: "session-id",
            x: 24,
            y: 48,
            resolved: false,
          })
          .pipe(Effect.forkChild);
        yield* Queue.take(opened);
        yield* electron.stop();
        expect(yield* Fiber.join(showing)).toEqual({ action: undefined });
        expect(native.closePopup).toHaveBeenCalledOnce();
        yield* electron.stop();
        expect(native.closePopup).toHaveBeenCalledOnce();
      }),
  );

  it.effect.each(["select", "dismiss"] as const)(
    "transcript and composer menus %s preserve actions and native role ordering",
    (choice) =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const connectionId = Context.get(context, ClientConnections).desktop(42);
        native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
        native.fromWebContents.mockReturnValue({ id: 1 });
        native.popup.mockImplementation(({ callback }) => {
          const item = native.template.find((entry) => entry.label === "Chat about this");
          if (!item?.click) throw new Error("Missing transcript action");
          if (choice === "select") Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        expect(
          yield* electron.showTranscriptSelectionContextMenu(connectionId, {
            canChat: true,
            canAnnotate: true,
          }),
        ).toEqual({ action: choice === "select" ? "chat-about-selection" : undefined });
        expect(native.template.map((item) => item.role ?? item.label)).toEqual([
          "copy",
          "Add annotation",
          "Chat about this",
          "selectAll",
        ]);
        expect(native.menuIcon).toHaveBeenCalledWith(expect.any(Buffer), { scaleFactor: 2 });
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        native.fromId.mockImplementation(() => {
          queueMicrotask(() =>
            owner.webContents.emit(
              "context-menu",
              {},
              {
                isEditable: true,
                spellcheckEnabled: true,
                misspelledWord: "wrod",
                dictionarySuggestions: ["word"],
              },
            ),
          );
          return owner.webContents;
        });
        native.popup.mockImplementation(({ callback }) => {
          expect(native.template[0]?.label).toBe("word");
          const item = native.template.find((entry) => entry.label === "Insert model reference");
          if (!item?.click) throw new Error("Missing composer action");
          if (choice === "select") Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        expect(
          yield* electron.showComposerContextMenu(connectionId, {
            selection: "text",
            canInsertModel: true,
            canInsertSession: false,
            canMoveDraft: true,
            x: 24,
            y: 48,
          }),
        ).toEqual({ action: choice === "select" ? "insert-model" : undefined });
        expect(
          native.template.find((item) => item.label === "Move draft to session…")?.enabled,
        ).toBe(true);
        expect(native.template.some((item) => item.label?.startsWith("Reword"))).toBe(false);
        expect(
          native.template.find((item) => item.label === "Insert session reference")?.enabled,
        ).toBe(false);
      }),
  );

  it.effect.each([
    {
      word: "wrod",
      suggestions: ["word", "rod", "wood", "road", "row", "sixth"],
      enabled: true,
      labels: ["word", "rod", "wood", "road", "row"],
    },
    { word: "zzzzzzzzz", suggestions: [], enabled: true, labels: ["No Suggestions"] },
    { word: "", suggestions: [], enabled: true, labels: [] },
    { word: "wrod", suggestions: ["word"], enabled: false, labels: ["word"] },
    { word: "", suggestions: [], enabled: false, labels: [] },
  ])(
    "composer spelling word=$word enabled=$enabled preserves native edits and Cake actions",
    ({ word, suggestions, enabled, labels }) =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        native.fromWebContents.mockReturnValue(owner);
        const destroyedListeners = owner.webContents.listenerCount("destroyed");
        native.fromId.mockImplementation(() => {
          queueMicrotask(() =>
            owner.webContents.emit(
              "context-menu",
              {},
              {
                isEditable: true,
                spellcheckEnabled: enabled,
                misspelledWord: word,
                dictionarySuggestions: suggestions,
              },
            ),
          );
          return owner.webContents;
        });
        native.popup.mockImplementation(({ callback }) => {
          expect(native.template.slice(0, labels.length).map((item) => item.label)).toEqual(labels);
          if (labels[0] === "No Suggestions") expect(native.template[0]?.enabled).toBe(false);
          if (labels[0] === "word") {
            Reflect.apply(native.template[0]!.click!, undefined, []);
            expect(native.replaceMisspelling).toHaveBeenCalledExactlyOnceWith("word");
          }
          callback?.();
        });
        expect(
          yield* electron.showComposerContextMenu(1, {
            selection: "",
            x: 24,
            y: 48,
            canInsertModel: true,
            canInsertSession: true,
            canMoveDraft: true,
          }),
        ).toEqual({ action: undefined });
        expect(native.popup).toHaveBeenCalledOnce();
        expect(native.template.filter((item) => item.role).map((item) => item.role)).toEqual([
          "cut",
          "copy",
          "paste",
          "selectAll",
        ]);
        expect(
          native.template
            .filter((item) => item.label)
            .slice(labels.length)
            .map((item) => item.label),
        ).toEqual(["Insert model reference", "Insert session reference", "Move draft to session…"]);
        expect(owner.webContents.listenerCount("destroyed")).toBe(destroyedListeners);
      }),
  );

  it.effect(
    "a composer request arriving after Chromium's native event still shows Cake's composer menu",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        native.fromWebContents.mockReturnValue(owner);
        native.fromId.mockReturnValue(owner.webContents);
        native.popup.mockImplementation(({ callback }) => {
          const item = native.template.find((entry) => entry.label === "Insert model reference");
          if (!item?.click) throw new Error("Missing composer action");
          Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            vi.useRealTimers();
          }),
        );
        // Chromium's native event wins the race with the renderer's composer request.
        owner.webContents.emit(
          "context-menu",
          {},
          {
            isEditable: true,
            misspelledWord: "",
            dictionarySuggestions: [],
            editFlags: { canCut: true, canCopy: true, canPaste: true },
          },
        );
        expect(
          yield* electron.showComposerContextMenu(1, {
            selection: "",
            x: 24,
            y: 48,
            canInsertModel: true,
            canInsertSession: true,
            canMoveDraft: false,
          }),
        ).toEqual({ action: "insert-model" });
        expect(native.popup).toHaveBeenCalledOnce();
        // The held native event is consumed; the generic edit menu never follows.
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(200));
        expect(native.popup).toHaveBeenCalledOnce();
      }),
  );

  it.effect.each(["stop", "destroy", "interrupt"] as const)(
    "pending composer context-menu cleans up on %s before Chromium responds",
    (reason) =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const owner = electron.windowsForWorkspace("/project")[0]![1];
        const listeners = owner.webContents.listenerCount("destroyed");
        native.fromWebContents.mockReturnValue(owner);
        const waiting = yield* Queue.unbounded<void>();
        native.fromId.mockImplementation(() => {
          Queue.offerUnsafe(waiting, undefined);
          return owner.webContents;
        });
        const showing = yield* electron
          .showComposerContextMenu(1, {
            selection: "",
            x: 24,
            y: 48,
            canInsertModel: true,
            canInsertSession: false,
            canMoveDraft: false,
          })
          .pipe(Effect.forkChild);
        yield* Queue.take(waiting);
        if (reason === "interrupt") yield* Fiber.interrupt(showing);
        else {
          if (reason === "stop") yield* electron.stop();
          else owner.webContents.emit("destroyed");
          expect(yield* Fiber.join(showing)).toEqual({ action: undefined });
        }
        expect(native.popup).not.toHaveBeenCalled();
        expect(owner.webContents.listenerCount("destroyed")).toBeLessThanOrEqual(listeners);
      }),
  );

  it.effect.each(["select", "dismiss"] as const)(
    "native Project menu %s returns a validated automation action or dismissal",
    (choice) =>
      Effect.gen(function* () {
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const connectionId = Context.get(context, ClientConnections).desktop(42);
        const owner = { id: 1 };
        native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
        native.fromWebContents.mockReturnValue(owner);
        native.popup.mockImplementation(({ callback }) => {
          const item = native.template.find((entry) => entry.label === "New Automation…");
          if (!item?.click) throw new Error("Missing native New Automation action");
          if (choice === "select") Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        const result = yield* electron.showProjectContextMenu(connectionId, {
          path: "/project",
          x: 24,
          y: 48,
          sessionSort: "date",
          resolvedWorktreeCount: 0,
        });
        expect(result.action).toBe(choice === "select" ? "new-automation" : undefined);
        expect(native.popup).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ window: owner, x: 24, y: 48 }),
        );
        expect(
          yield* Schema.decodeUnknownEffect(cakeRpcSuccessSchemas["show-project-context-menu"])(
            result,
          ),
        ).toEqual(result);
      }),
  );
  it.effect("native Browser menu marks where the page is saved and returns one choice", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(live);
      const electron = Context.get(context, Electron);
      const connectionId = Context.get(context, ClientConnections).desktop(42);
      native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
      native.fromWebContents.mockReturnValue({ id: 1 });
      native.popup.mockImplementation(({ callback }) => {
        const item = native.template.find((entry) => entry.label === "Home Page for cake");
        if (item?.click) Reflect.apply(item.click, undefined, []);
        callback?.();
      });
      const result = yield* electron.showBrowserMenu(connectionId, {
        menu: {
          _tag: "Page",
          favorite: { allProjects: true, project: false },
          home: { allProjects: false, project: false },
        },
        projectName: "cake",
        x: 24,
        y: 48,
      });
      expect(result).toEqual({ action: "home-project" });
      expect(native.template.map(({ label, type, checked }) => label ?? type ?? checked)).toEqual([
        "Favorite for All Projects",
        "Favorite for cake",
        "separator",
        "Home Page for All Projects",
        "Home Page for cake",
      ]);
      expect(native.template[0]).toMatchObject({ type: "checkbox", checked: true });
    }),
  );
  it.effect.each([true, false])(
    "native Project menu offers Attach Session only when an integration can attach (%s)",
    (canAttachSession) =>
      Effect.gen(function* () {
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const connectionId = Context.get(context, ClientConnections).desktop(42);
        native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
        native.fromWebContents.mockReturnValue({ id: 1 });
        native.popup.mockImplementation(({ callback }) => {
          const item = native.template.find((entry) => entry.label === "Attach Session…");
          if (item?.click) Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        const result = yield* electron.showProjectContextMenu(connectionId, {
          path: "/project",
          x: 24,
          y: 48,
          sessionSort: "date",
          resolvedWorktreeCount: 0,
          canAttachSession,
        });
        expect(result.action).toBe(canAttachSession ? "attach-session" : undefined);
        expect(
          yield* Schema.decodeUnknownEffect(cakeRpcSuccessSchemas["show-project-context-menu"])(
            result,
          ),
        ).toEqual(result);
      }),
  );
  it.effect.each([true, false])(
    "native historical session menu only copies its ID (resolved=%s)",
    (resolved) =>
      Effect.gen(function* () {
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const connectionId = Context.get(context, ClientConnections).desktop(42);
        native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
        native.fromWebContents.mockReturnValue({ id: 1 });
        native.popup.mockImplementation(({ callback }) => callback?.());
        yield* electron.showSessionContextMenu(connectionId, {
          sessionId: "previous",
          x: 24,
          y: 48,
          resolved,
          historical: true,
          unread: false,
          canReview: true,
        });
        expect(native.template.map((entry) => entry.label)).toEqual(["Copy Session ID"]);
      }),
  );

  it.effect.each(["project", "session"] as const)(
    "native %s menu offers Remove from Recents only for a recent rail item",
    (kind) =>
      Effect.gen(function* () {
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const connectionId = Context.get(context, ClientConnections).desktop(42);
        native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
        native.fromWebContents.mockReturnValue({ id: 1 });
        const labels: string[][] = [];
        native.popup.mockImplementation(({ callback }) => {
          labels.push(native.template.flatMap((entry) => (entry.label ? [entry.label] : [])));
          const item = native.template.find((entry) => entry.label === "Remove from Recents");
          if (item?.click) Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        const show = (recent: object) =>
          kind === "project"
            ? electron.showProjectContextMenu(connectionId, {
                path: "/project",
                x: 24,
                y: 48,
                sessionSort: "date",
                resolvedWorktreeCount: 0,
                ...recent,
              })
            : electron.showSessionContextMenu(connectionId, {
                sessionId: "session-id",
                x: 24,
                y: 48,
                resolved: false,
                ...recent,
              });
        expect((yield* show({})).action).toBeUndefined();
        const result = yield* show({ recent: true });
        expect(result).toEqual({ action: "remove-from-recents" });
        // Projects keep their existing actions; a session tile had none to keep.
        expect(labels[1]).toEqual([
          "Remove from Recents",
          ...(kind === "project" ? labels[0]! : []),
        ]);
        expect(
          yield* Schema.decodeUnknownEffect(cakeRpcSuccessSchemas[`show-${kind}-context-menu`])(
            result,
          ),
        ).toEqual(result);
      }),
  );
  it.effect.each([
    {
      resolved: false,
      familyChild: false,
      permanent: false,
      delegated: false,
      unread: true,
      label: "Resolve",
      action: "resolve",
      labels: ["Move to Delegated", "Rename", "Copy Session ID", "Resolve"],
    },
    {
      resolved: true,
      familyChild: false,
      permanent: false,
      delegated: false,
      unread: false,
      label: "Delete",
      action: "delete",
      labels: ["Move to Delegated", "Unresolve", "Copy Session ID", "Delete"],
    },
    {
      resolved: true,
      familyChild: true,
      permanent: false,
      delegated: false,
      unread: false,
      label: "Unresolve",
      action: "unresolve",
      labels: ["Move to Delegated", "Unresolve", "Copy Session ID"],
    },
    {
      resolved: false,
      familyChild: false,
      permanent: true,
      delegated: false,
      unread: true,
      label: "Mark as Read",
      action: "mark-read",
      labels: ["Mark as Read", "Mark as Unread", "Copy Session ID"],
    },
    {
      resolved: false,
      familyChild: false,
      permanent: false,
      delegated: false,
      unread: true,
      label: "Move to Delegated",
      action: "move-to-delegated",
      labels: ["Move to Delegated", "Rename", "Copy Session ID", "Resolve"],
    },
    {
      resolved: false,
      familyChild: true,
      permanent: false,
      delegated: true,
      unread: true,
      label: "Move to My sessions",
      action: "move-to-user",
      labels: ["Move to My sessions", "Rename", "Copy Session ID", "Resolve"],
    },
    {
      resolved: false,
      familyChild: false,
      permanent: false,
      delegated: true,
      unread: true,
      fastTrack: true,
      label: "Fast Track",
      action: "fast-track",
      labels: ["Move to My sessions", "Rename", "Copy Session ID", "Fast Track", "Resolve"],
    },
  ])(
    "session menu $label preserves state-dependent actions and settles before popup dismissal",
    (choice) =>
      Effect.gen(function* () {
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const connectionId = Context.get(context, ClientConnections).desktop(42);
        native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
        native.fromWebContents.mockReturnValue({ id: 1 });
        native.popup.mockImplementation(({ callback }) => {
          expect(native.template.flatMap((entry) => (entry.label ? [entry.label] : []))).toEqual(
            choice.labels,
          );
          const item = native.template.find((entry) => entry.label === choice.label);
          if (!item?.click) throw new Error(`Missing ${choice.label}`);
          Reflect.apply(item.click, undefined, []);
          callback?.();
        });
        const result = yield* electron.showSessionContextMenu(connectionId, {
          sessionId: "session-id",
          x: 24,
          y: 48,
          resolved: choice.resolved,
          familyChild: choice.familyChild,
          permanent: choice.permanent,
          delegated: choice.delegated,
          unread: choice.unread,
          ...("fastTrack" in choice ? { fastTrack: choice.fastTrack } : null),
        });
        if ("fastTrack" in choice)
          expect(native.template.find((entry) => entry.label === "Fast Track")).toMatchObject({
            type: "checkbox",
            checked: choice.fastTrack,
          });
        expect(result).toEqual({ action: choice.action });
        expect(
          yield* Schema.decodeUnknownEffect(cakeRpcSuccessSchemas["show-session-context-menu"])(
            result,
          ),
        ).toEqual(result);
      }),
  );

  it.effect("copies decoded pixels and reports native failures without writing empty images", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(live);
      const service = Context.get(context, Electron);
      const connectionId = Context.get(context, ClientConnections).desktop(42);
      native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false });
      const image = { isEmpty: () => false, toPNG: () => Buffer.from("pixels") };
      native.decodeImage.mockReturnValue(image);
      yield* service.copyImage(connectionId, { dataUrl: "data:image/png;base64,cGl4ZWxz" });
      expect(native.decodeImage).toHaveBeenCalledWith("data:image/png;base64,cGl4ZWxz");
      expect(native.writeClipboard).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ data: { "image/png": expect.any(Blob) } }),
      ]);
      const png = native.writeClipboard.mock.calls[0]![0][0]!.data["image/png"];
      if (!(png instanceof Blob)) throw new Error("Missing PNG payload");
      expect(png.type).toBe("image/png");
      expect(yield* Effect.promise(() => png.text())).toBe("pixels");
      native.writeClipboard.mockClear();
      native.decodeImage.mockReturnValue({ isEmpty: () => true });
      const invalid = yield* service
        .copyImage(connectionId, { dataUrl: "invalid" })
        .pipe(Effect.flip);
      expect(invalid.message).toContain("could not be decoded");
      expect(native.writeClipboard).not.toHaveBeenCalled();
      native.decodeImage.mockReturnValue(image);
      native.writeClipboard.mockRejectedValue(new Error("Clipboard unavailable"));
      const failed = yield* service.copyImage(connectionId, { dataUrl: "valid" }).pipe(Effect.flip);
      expect(failed.message).toBe("Clipboard unavailable");
      native.fromId.mockReturnValue(undefined);
      const disconnected = yield* service
        .copyImage(connectionId, { dataUrl: "valid" })
        .pipe(Effect.flip);
      expect(disconnected.message).toBe("Renderer connection is no longer active");
    }),
  );

  it.effect.each([
    { mode: "background", smoke: "1", activations: [] },
    { mode: "ordinary", smoke: undefined, activations: ["restore", "focus"] },
  ])("$mode second launches obey native activation policy", ({ smoke, activations }) =>
    Effect.gen(function* () {
      native.destroyed = false;
      native.windowShows = [];
      native.activations = [];
      const context = yield* Layer.build(live).pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown({ CAKE_ELECTRON_SMOKE: smoke })),
        ),
      );
      const electron = Context.get(context, Electron);
      yield* electron.start({
        flushWindowState: () => Effect.succeed({}),
        onWindowCloseRequested: () => {},
        backToAgentForWindow: () => false,
        onWindowClosed: () => {},
        allowProjectPath: () => Effect.void,
      });
      yield* electron.focusOrCreateWindow();
      expect(native.activations).toEqual(activations);
      expect(native.windowShows).toEqual([smoke === "1" ? false : undefined]);
      // A second launch must still recreate a closed window; smoke-mode creation stays hidden.
      Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
      const windows = electron.windowsForWorkspace("/project");
      expect(windows).toHaveLength(1);
      windows[0]?.[1].destroy();
      native.destroyed = false;
      yield* electron.focusOrCreateWindow();
      expect(native.windowShows).toEqual([
        smoke === "1" ? false : undefined,
        smoke === "1" ? false : undefined,
      ]);
      expect(native.activations).toEqual(activations);
      yield* electron.stop();
    }),
  );

  it.effect(
    "waits for the final renderer save before closing and coalesces repeated close clicks",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const requested = yield* Queue.unbounded<number>();
        const saving = yield* Deferred.make<void>();
        const saveStarted = yield* Deferred.make<void>();
        yield* electron.start({
          flushWindowState: () =>
            Deferred.succeed(saveStarted, undefined).pipe(
              Effect.andThen(Deferred.await(saving)),
              Effect.as({}),
            ),
          onWindowCloseRequested: (id) => {
            Queue.offerUnsafe(requested, id);
          },
          backToAgentForWindow: () => false,
          onWindowClosed: () => {},
          allowProjectPath: () => Effect.void,
        });
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const window = electron.windowsForWorkspace("/project")[0]![1];
        window.close();
        window.close();
        expect(yield* Queue.take(requested)).toBe(1);
        expect(yield* Queue.size(requested)).toBe(0);
        expect(native.destroyed).toBe(false);
        const closing = yield* electron.closeWindow(1).pipe(Effect.forkChild);
        yield* Deferred.await(saveStarted);
        expect(native.destroyed).toBe(false);
        yield* Deferred.succeed(saving, undefined);
        yield* Fiber.join(closing);
        expect(native.destroyed).toBe(true);
      }),
  );

  it.effect(
    "a close that only leaves a view keeps the window, but quitting is never stopped by it",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        native.confirm.mockClear();
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const requested = yield* Queue.unbounded<number>();
        let viewOpen = true;
        yield* electron.start({
          ...windowLifecycle,
          flushWindowState: (_id, closing) =>
            Effect.sync(() => {
              if (!closing || !viewOpen) return {};
              viewOpen = false;
              return { leftView: true };
            }),
          onWindowCloseRequested: (id) => {
            Queue.offerUnsafe(requested, id);
          },
        });
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        const window = electron.windowsForWorkspace("/project")[0]![1];
        expect(yield* electron.prepareToQuit({ unattended: false })).toBe(true);
        expect(viewOpen).toBe(true);
        window.close();
        yield* electron.closeWindow(yield* Queue.take(requested));
        expect(native.destroyed).toBe(false);
        // The next click is a new request, which closes the window.
        window.close();
        yield* electron.closeWindow(yield* Queue.take(requested));
        expect(native.destroyed).toBe(true);
        expect(native.confirm).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "save failures keep windows open unless the user explicitly discards the latest settings",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        native.confirm.mockClear();
        native.confirm.mockResolvedValue({ response: 0 });
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        yield* electron.start({
          flushWindowState: () =>
            Effect.fail(coordinatorError("requestWindowStateFlush", "Disk full")),
          onWindowCloseRequested: () => {},
          backToAgentForWindow: () => false,
          onWindowClosed: () => {},
          allowProjectPath: () => Effect.void,
        });
        expect(yield* electron.prepareToQuit({ unattended: false })).toBe(false);
        yield* electron.closeWindow(1);
        expect(native.destroyed).toBe(false);
        expect(native.confirm).toHaveBeenCalledTimes(2);
        // Nobody may be there to answer when Cake restarts itself.
        expect(yield* electron.prepareToQuit({ unattended: true })).toBe(true);
        expect(native.confirm).toHaveBeenCalledTimes(2);
        native.confirm.mockResolvedValue({ response: 1 });
        expect(yield* electron.prepareToQuit({ unattended: false })).toBe(true);
        yield* electron.closeWindow(1);
        expect(native.destroyed).toBe(true);
      }),
  );

  it.effect("asks before quitting ends a widget's recording, in every kind of window", () =>
    Effect.gen(function* () {
      native.destroyed = false;
      native.confirm.mockClear();
      native.confirm.mockResolvedValue({ response: 0 });
      const context = yield* background;
      const electron = Context.get(context, Electron);
      const recording = new Map<number, string[]>();
      yield* electron.start({
        ...windowLifecycle,
        flushWindowState: (id) => Effect.succeed({ recordings: recording.get(id) ?? [] }),
      });
      native.fromId.mockReturnValue({ isDestroyed: () => false });
      native.ids = { window: 2, contents: 43 };
      yield* electron.openArtifactWindow(1, { lineageId: decodeArtifactLineageId("minutes") });
      expect(yield* electron.prepareToQuit({ unattended: false })).toBe(true);
      expect(native.confirm).not.toHaveBeenCalled();
      const connections = Context.get(context, ClientConnections);
      for (const contents of [42, 43]) {
        recording.clear();
        recording.set(
          connections.forNative(contents)!,
          contents === 42 ? ["Minutes", "Agenda"] : ["Minutes"],
        );
        native.confirm.mockResolvedValue({ response: 0 });
        expect(yield* electron.prepareToQuit({ unattended: false })).toBe(false);
        expect(native.confirm).toHaveBeenLastCalledWith(
          expect.objectContaining({ webContents: expect.objectContaining({ id: contents }) }),
          expect.objectContaining({
            message:
              contents === 42
                ? "Quit and lose the recordings in “Minutes” and “Agenda”?"
                : "Quit and lose the recording in “Minutes”?",
            buttons: ["Keep open", "Quit and discard"],
            cancelId: 0,
          }),
        );
        native.confirm.mockResolvedValue({ response: 1 });
        expect(yield* electron.prepareToQuit({ unattended: false })).toBe(true);
      }
      // Nobody may be there to answer when Cake restarts itself.
      expect(yield* electron.prepareToQuit({ unattended: true })).toBe(true);
      expect(native.confirm).toHaveBeenCalledTimes(4);
      yield* electron.stop();
    }),
  );

  it.effect("native window closure reads and releases the shared workspace authority", () =>
    Effect.gen(function* () {
      native.destroyed = false;
      const context = yield* Layer.build(live);
      const electron = Context.get(context, Electron);
      const workspaces = Context.get(context, ClientWorkspaces);
      const onWindowClosed = vi.fn();
      yield* electron.start({
        flushWindowState: () => Effect.succeed({}),
        onWindowCloseRequested: () => {},
        backToAgentForWindow: () => false,
        onWindowClosed,
        allowProjectPath: () => Effect.void,
      });
      workspaces.associateWorkspace(1, "/project");
      workspaces.associateWorkspace(7, "/project");
      const windows = electron.windowsForWorkspace("/project");
      expect(windows.map(([id]) => id)).toEqual([1]);
      workspaces.associateWorkspace(1, "/new");
      expect(electron.windowsForWorkspace("/project")).toEqual([]);
      expect(electron.windowsForWorkspace("/new").map(([id]) => id)).toEqual([1]);
      workspaces.forgetWorkspace("/new");
      expect(electron.windowsForWorkspace("/new")).toEqual([]);
      workspaces.associateWorkspace(1, "/current");
      windows[0]?.[1].destroy();
      expect(onWindowClosed).toHaveBeenCalledWith(1, "/current", 42);
      expect(workspaces.workspaceForConnection(1)).toBeUndefined();
      expect(workspaces.workspaceForConnection(7)).toBe("/project");
      expect(electron.windowsForWorkspace("/current")).toEqual([]);
      // An association is not proof of a native window: native APIs still check it.
      const error = yield* Effect.flip(electron.chooseProject(7, {}));
      expect(error.message).toBe("Renderer connection is no longer active");
    }),
  );

  it.effect(
    "screen lock and sleep stop voice mode in this Mac's windows, but focus changes do not",
    () =>
      Effect.gen(function* () {
        native.destroyed = false;
        const context = yield* Layer.build(live);
        const electron = Context.get(context, Electron);
        const events = Context.get(context, ClientEvents);
        const subscribe = Effect.fnUntraced(function* (connectionId: number) {
          const received = yield* Queue.unbounded<CakeEvent>();
          yield* events.application(connectionId).pipe(
            Stream.runForEach((event) => Queue.offer(received, event)),
            Effect.forkScoped,
          );
          yield* Queue.take(received);
          return received;
        });
        const desktop = yield* subscribe(1);
        const remote = yield* subscribe(7);
        yield* electron.start(windowLifecycle);
        Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
        electron.windowsForWorkspace("/project")[0]![1].emit("blur");
        native.power.get("lock-screen")?.();
        native.power.get("suspend")?.();
        const barrier = { type: "models-catalog-changed" } as const;
        events.broadcast(barrier);
        expect(yield* Queue.take(desktop)).toEqual({
          type: "voice-stop-requested",
          cause: "screen-locked",
        });
        expect(yield* Queue.take(desktop)).toEqual({
          type: "voice-stop-requested",
          cause: "sleep",
        });
        expect(yield* Queue.take(desktop)).toEqual(barrier);
        expect(yield* Queue.take(remote)).toEqual(barrier);
        yield* electron.stop();
        expect(native.power.size).toBe(0);
      }),
  );

  it.effect("a desktop that shows another computer's Cake opens none of its files here", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        makeElectronLive({ ...options, remote: "wss://cake.example/rpc" }).pipe(
          Layer.provideMerge(Clients),
        ),
      );
      const connectionId = Context.get(context, ClientConnections).desktop(42);
      const downloadURL = vi.fn<(url: string) => void>();
      native.fromId.mockReturnValue({ id: 42, isDestroyed: () => false, downloadURL });
      const electron = Context.get(context, Electron);
      const token = "a".repeat(64);
      for (const action of ["open", "show-in-finder"] as const) {
        const refused = yield* electron
          .openLinkedFile(connectionId, { token, action })
          .pipe(Effect.flip);
        expect(refused.message).toBe("This file is on another computer");
      }
      expect(yield* electron.openLinkedFile(connectionId, { token, action: "download" })).toEqual({
        shownIn: "download",
      });
      expect(downloadURL).toHaveBeenCalledExactlyOnceWith(
        `https://cake.example/linked-files/${token}?download`,
      );
    }),
  );

  it.effect("the Cake menu offers what the left bar does, in the usual macOS order", () =>
    Effect.gen(function* () {
      const cakeMenu = Effect.fnUntraced(function* (remote?: string) {
        native.destroyed = false;
        const context = yield* Layer.build(
          makeElectronLive({ ...options, ...(remote ? { remote } : null) }).pipe(
            Layer.provideMerge(Clients),
          ),
        );
        const electron = Context.get(context, Electron);
        yield* electron.start(windowLifecycle);
        const items = native.template.find((item) => item.label === "Cake")?.submenu;
        yield* electron.stop();
        if (!Array.isArray(items)) throw new Error("Cake menu missing");
        expect(items.filter((item) => item.accelerator)).toMatchObject([
          { label: "Settings", accelerator: "CommandOrControl+," },
        ]);
        return items.map((item) => item.label ?? item.role ?? "-");
      });
      const local = yield* cakeMenu();
      expect(local).toEqual([
        "About Cake",
        "Check for Updates…",
        "-",
        "Settings",
        "-",
        "Artifacts",
        "Automations",
        "Activity history",
        "Plan usage",
        "Browser sharing",
        "-",
        "services",
        "-",
        "hide",
        "hideOthers",
        "unhide",
        "-",
        "quit",
      ]);
      // Another computer's Cake cannot be shared from here, and the left bar has no such button.
      expect(yield* cakeMenu("ws://cake.example:4317/rpc")).toEqual(
        local.filter((label) => label !== "Browser sharing"),
      );
    }),
  );

  it.effect("the application menu shows the chosen Cake Chat shortcut", () =>
    Effect.gen(function* () {
      // A smoke process never registers system-wide shortcuts.

      native.destroyed = false;
      const context = yield* background;
      const electron = Context.get(context, Electron);
      yield* electron.start(windowLifecycle);
      Context.get(context, ClientWorkspaces).associateWorkspace(1, "/project");
      const owner = electron.windowsForWorkspace("/project")[0]![1];
      native.fromId.mockReturnValue(owner.webContents);
      const accelerator = () =>
        native.applicationMenu?.getMenuItemById("cake-chat-overlay")?.accelerator;
      expect(accelerator()).toBe("CommandOrControl+`");
      for (const [shortcut, shown] of [
        ["Mod+`", "CommandOrControl+`"],
        ["Mod+Shift+K", "CommandOrControl+Shift+K"],
        ["", undefined],
      ] as const) {
        yield* electron.configureCakeChatOverlay(1, { shortcut, captureSelectedText: true });
        expect(accelerator()).toBe(shown);
      }
      yield* electron.stop();
    }),
  );

  it.effect("native menu and backend publication share one event authority", () =>
    Effect.gen(function* () {
      native.destroyed = false;
      const context = yield* Layer.build(live);
      const electron = Context.get(context, Electron);
      const events = Context.get(context, ClientEvents);
      const workspaces = Context.get(context, ClientWorkspaces);
      const received = yield* Queue.unbounded<CakeEvent>();
      yield* events.vscode(1).pipe(
        Stream.runForEach((event) => Queue.offer(received, event)),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(received)).toEqual({
        type: "renderer-events-ready",
        channel: "vscode",
      });
      yield* electron.start({
        flushWindowState: () => Effect.succeed({}),
        onWindowCloseRequested: () => {},
        backToAgentForWindow: () => false,
        onWindowClosed: () => {},
        allowProjectPath: () => Effect.void,
      });
      const submenu = native.template.find((item) => item.label === "Window")?.submenu;
      if (!Array.isArray(submenu)) throw new Error("Window menu missing");
      const toggle = submenu.find((item) => item.label === "Toggle Agent / VS Code");
      if (!toggle?.click) throw new Error("Toggle menu action missing");
      // The native implementation's callback does not use the Electron click arguments.
      Reflect.apply(toggle.click, undefined, []);
      expect(yield* Queue.take(received)).toEqual({
        type: "embedded-editor-toggle-mode-requested",
      });
      events.broadcast({ type: "embedded-editor-toggle-sidebar", workspacePath: "/project" });
      expect(yield* Queue.take(received)).toEqual({
        type: "embedded-editor-toggle-sidebar",
        workspacePath: "/project",
      });
      workspaces.associateWorkspace(1, "/project");
      workspaces.associateWorkspace(7, "/project");
      expect(electron.windowsForWorkspace("/project").map(([id]) => id)).toEqual([1]);
      yield* electron.stop();
      expect(native.destroyed).toBe(true);
      expect(workspaces.workspaceForConnection(1)).toBeUndefined();
      expect(workspaces.workspaceForConnection(7)).toBe("/project");
      // Stopping the desktop adapter must not tear down another transport's event authority.
      events.broadcast({ type: "embedded-editor-toggle-chat", workspacePath: "/project" });
      expect(yield* Queue.take(received)).toEqual({
        type: "embedded-editor-toggle-chat",
        workspacePath: "/project",
      });
    }),
  );
});
