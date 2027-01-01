import { Config, Effect, Layer, Option, Queue, Stream } from "effect";
import { realpath, stat } from "node:fs/promises";
import {
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  shell,
  systemPreferences,
  webContents,
  type App,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  type WebContents,
} from "electron";
import { createModifierTapTracker } from "../../contracts/application/modifier-tap";
import { markCakeWindow } from "./cake-windows";
import { ScreenCaptureWindow } from "./ScreenCaptureWindow";
import { AppUpdateChecks } from "./AppUpdateChecks";
import { ArtifactWindows } from "./ArtifactWindows";
import { CakeChatOverlayWindow } from "./CakeChatOverlayWindow";
import { DEFAULT_CAKE_CHAT_OVERLAY_SHORTCUT } from "../../contracts/desktop/cake-chat-overlay-data";
import { captureAccelerator } from "../../contracts/desktop/screen-capture-data";
import type { CakeWindowFocus } from "./cake-chat-overlay-policy";
import { ACCESSIBILITY_PERMISSION_MESSAGE, readSelectedText, runOsaScript } from "./selected-text";
import { shouldAllowNavigation } from "./navigation-policy";
import { installRendererDiagnostics } from "./renderer-diagnostics";
import {
  disposeWindowResponsivenessDiagnostics,
  installWindowResponsivenessDiagnostics,
  type WindowDiagnostic,
} from "./window-responsiveness-diagnostics";
import { diagnosticId } from "../diagnostics/responsiveness-diagnostics";
import { startupDiagnostics } from "../diagnostics/startup-diagnostics";
import { makeRendererStartupReceiver } from "../diagnostics/renderer-startup-timing";
import { CAKE_TITLE_BAR_HEIGHT, Electron, type ElectronWindowLifecycle } from "./Electron";
import { type CakeMenuDestination, cakeMenuLabels } from "../../contracts/desktop/cake-menu";
import type { CakeEvent } from "../../contracts/application/cake-rpc-contract";
import { ElectronError } from "../../contracts/desktop/electron-errors";
import { makeElectronContextMenus } from "./ElectronContextMenus";
import { openInDefaultApp, showInFinder } from "./linked-file-opening";
import { linkedFileHost } from "./linked-file-protocol";
import { linkedFileAddress } from "../../contracts/filesystem/linked-file-address";
import { ClientConnections } from "../clients/ClientConnections";
import { ActivityHistory } from "../storage/ActivityHistory";
import { ClientEvents } from "../clients/ClientEvents";
import { ClientWorkspaces } from "../clients/ClientWorkspaces";

const TRAFFIC_LIGHT_X = 18;
/** Time for the window server to remove a hidden window before a screen still is taken. */
const OVERLAY_HIDE_SETTLE_MS = 150;
const TRAFFIC_LIGHT_DIAMETER = 14;

export interface ElectronLiveOptions {
  readonly application: App;
  readonly cakeIconPath: string;
  readonly annotationMenuIconPath: string;
  readonly chatMenuIconPath: string;
  readonly preloadPath: string;
  readonly rendererPath: string;
  /** Address of another computer's Cake that this desktop shows. It cannot share that Cake. */
  readonly remote?: string;
}

const electronError = (cause: unknown) =>
  new ElectronError({ message: cause instanceof Error ? cause.message : String(cause) });

const trafficLightPosition = (titleBarHeight: number) => ({
  x: TRAFFIC_LIGHT_X,
  y: Math.round((titleBarHeight - TRAFFIC_LIGHT_DIAMETER) / 2),
});

const makeElectronService = (
  environment: {
    readonly smoke: boolean;
    readonly rendererUrl: string | undefined;
    readonly manualReload: boolean;
  },
  options: ElectronLiveOptions,
  clientEvents: ClientEvents["Service"],
  clientWorkspaces: ClientWorkspaces["Service"],
  connections: ClientConnections["Service"],
  reportStartup: (phase: string, fields?: Readonly<Record<string, string | number>>) => void,
  reportWindow: (record: WindowDiagnostic) => void,
  reportCrash: (crash: { readonly window: number; readonly phase: string }) => void,
  history: ActivityHistory["Service"] | undefined,
) => {
  let startupWindowCreated = false;
  const windows = new Map<number, BrowserWindow>();
  const updates = new AppUpdateChecks(options.application, (version) =>
    history?.record({
      id: `app-update:${version}`,
      kind: "notification",
      title: `Cake ${version} is available`,
      detail: "Choose Check for Updates from the Cake menu to download.",
    }),
  );
  let lastFocusedWindow: BrowserWindow | undefined;
  /** The main window that the user is in, or was in last. */
  const currentWindow = () => {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && windows.has(focused.id)) return focused;
    return lastFocusedWindow && !lastFocusedWindow.isDestroyed()
      ? lastFocusedWindow
      : [...windows.values()].at(-1);
  };
  const stopVoice = (
    window: BrowserWindow,
    cause: Extract<CakeEvent, { type: "voice-stop-requested" }>["cause"],
  ) => {
    if (window.isDestroyed()) return;
    const connectionId = connections.forNative(window.webContents.id);
    if (connectionId !== undefined)
      clientEvents.sendTo(connectionId, { type: "voice-stop-requested", cause });
  };
  // Only this Mac's windows: a remote client's microphone is somewhere else.
  const onUserAway = (cause: "screen-locked" | "sleep") => {
    for (const window of windows.values()) stopVoice(window, cause);
  };
  const onScreenLocked = () => onUserAway("screen-locked");
  const onSleep = () => onUserAway("sleep");
  const capture = new ScreenCaptureWindow({
    preloadPath: options.preloadPath,
    rendererPath: options.rendererPath,
    rendererUrl: environment.rendererUrl,
    hidden: environment.smoke,
    // While the drop-down is open, a capture belongs to the conversation it shows.
    targetWindow: () => overlay.visibleWindow ?? currentWindow(),
    requestCapture: (window, talkAndDraw) =>
      clientEvents.sendTo(connectionForWindow(window), {
        type: "screen-capture-requested",
        ...(talkAndDraw && { talkAndDraw }),
      }),
    reservedShortcut: () => overlayMenuAccelerator,
    requestAttachment: (window, request) =>
      clientEvents.sendTo(connectionForWindow(window), {
        type: "screen-capture-attachment-requested",
        ...request,
      }),
  });
  const overlay: CakeChatOverlayWindow = new CakeChatOverlayWindow({
    preloadPath: options.preloadPath,
    rendererPath: options.rendererPath,
    rendererUrl: environment.rendererUrl,
    hidden: environment.smoke,
    registerShortcuts: !environment.smoke,
    focus: (): CakeWindowFocus => {
      const focused = BrowserWindow.getFocusedWindow();
      if (!focused) return "none";
      if (windows.has(focused.id)) return "main";
      return overlay.owns(focused) ? "overlay" : "other";
    },
    requestFromMain: () => {
      const focused = BrowserWindow.getFocusedWindow();
      const target = focused && windows.has(focused.id) ? focused : lastFocusedWindow;
      return Boolean(
        target &&
        !target.isDestroyed() &&
        clientEvents.sendTo(connectionForWindow(target), {
          type: "cake-chat-overlay-requested",
        }),
      );
    },
    prepareWindow: (window) => {
      connectWindow(window);
      installOverlayHotkeyInput(window);
    },
    onShown: (window, context) => {
      // The first drop-down creates the renderer; retry until it subscribes to events.
      let attempts = 0;
      const deliver = () => {
        if (window.isDestroyed()) return;
        const connectionId = connections.forNative(window.webContents.id);
        const delivered =
          connectionId !== undefined &&
          clientEvents.sendTo(connectionId, { type: "cake-chat-overlay-shown", ...context });
        if (!delivered && ++attempts < 100) setTimeout(deliver, 100);
      };
      deliver();
    },
    onHidden: (window) => stopVoice(window, "window-hidden"),
    readContext: async () => {
      const result = await readSelectedText({
        platform: process.platform,
        accessibilityTrusted: () => systemPreferences.isTrustedAccessibilityClient(false),
        runScript: runOsaScript,
        clipboardFallback: true,
      });
      if (result.kind === "text") return { selectedText: result.selection };
      if (result.kind === "failed")
        console.warn("[cake] Could not read selected text", result.message);
      // Explain a missing permission once per run instead of on every drop-down.
      if (result.kind !== "permission-denied" || accessibilityNoticeShown) return {};
      accessibilityNoticeShown = true;
      history?.record({
        kind: "notification",
        title: "Accessibility permission needed",
        detail: ACCESSIBILITY_PERMISSION_MESSAGE,
        tone: "warning",
      });
      return { notice: ACCESSIBILITY_PERMISSION_MESSAGE };
    },
    reportShortcutError: (message) => {
      const target =
        lastFocusedWindow && !lastFocusedWindow.isDestroyed()
          ? lastFocusedWindow
          : [...windows.values()].at(-1);
      const title = "Drop-down Cake Chat shortcut unavailable";
      if (target)
        clientEvents.sendTo(connectionForWindow(target), {
          type: "notification",
          title,
          message,
          tone: "error",
        });
      else history?.record({ kind: "notification", title, detail: message, tone: "error" });
    },
  });
  const artifactWindows = new ArtifactWindows({
    preloadPath: options.preloadPath,
    rendererPath: options.rendererPath,
    rendererUrl: environment.rendererUrl,
    iconPath: options.cakeIconPath,
    hidden: environment.smoke,
    prepareWindow: (window, openedBy) => connectWindow(window, openedBy),
  });
  let accessibilityNoticeShown = false;
  // Focus moves between windows as a blur followed by a focus; settle before deciding whether
  // the drop-down shortcut belongs to the system or to the focused Cake window.
  let overlayFocusSync: ReturnType<typeof setImmediate> | undefined;
  const syncOverlayShortcut = () => {
    if (overlayFocusSync) return;
    overlayFocusSync = setImmediate(() => {
      overlayFocusSync = undefined;
      overlay.sync();
    });
  };
  const installOverlayHotkeyInput = (window: BrowserWindow) => {
    const taps = createModifierTapTracker();
    window.on("blur", taps.reset);
    window.webContents.on("blur", taps.reset);
    window.webContents.on("before-mouse-event", taps.reset);
    window.webContents.on("before-input-event", (event, input) => {
      const hotkeyInput = {
        key: input.key,
        code: input.code,
        metaKey: input.meta,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
        repeat: input.isAutoRepeat,
        isComposing: input.isComposing,
      };
      const modifierTap = taps.input(input.type === "keyUp" ? "keyup" : "keydown", hotkeyInput);
      if (modifierTap) {
        clientEvents.sendTo(connectionForWindow(window), {
          type: "application-hotkey-input",
          ...hotkeyInput,
          modifierTap,
        });
      }
      // Native Command+Backquote is claimed by the application-menu accelerator below. Keep this
      // fallback for Backquote input delivered directly to Chromium and for modifier variants.
      if (process.platform !== "darwin" || !input.meta || input.code !== "Backquote") return;
      event.preventDefault();
      if (input.type !== "keyDown" || input.isAutoRepeat) return;
      if (!input.control && !input.alt && !input.shift && overlay.usesDefaultShortcut) {
        overlay.invokeLocalShortcut();
        return;
      }
      clientEvents.sendTo(connectionForWindow(window), {
        type: "application-hotkey-input",
        key: input.key,
        code: input.code,
        metaKey: input.meta,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
        repeat: input.isAutoRepeat,
        isComposing: false,
      });
    });
  };
  const fullscreenSurfaces = new Map<number, Set<string>>();
  const failedRenderers = new Set<number>();
  const pendingCloses = new Set<number>();
  const approvedCloses = new Set<number>();
  const fullscreenSurfaceListeners = new Set<
    (state: { readonly connectionId: number; readonly open: boolean }) => void
  >();
  let applicationQuitting = false;
  let stopped = false;
  let windowLifecycle: ElectronWindowLifecycle | undefined;
  const lifecycle = () => {
    if (!windowLifecycle) throw new Error("Electron window lifecycle has not started");
    return windowLifecycle;
  };

  const requireRendererConnection = (connectionId: number): WebContents => {
    const nativeId = connections.nativeId(connectionId);
    const sender = nativeId === undefined ? undefined : webContents.fromId(nativeId);
    if (!sender || sender.isDestroyed()) throw new Error("Renderer connection is no longer active");
    return sender;
  };

  const contextMenus = makeElectronContextMenus({
    annotationMenuIconPath: options.annotationMenuIconPath,
    chatMenuIconPath: options.chatMenuIconPath,
    requireRendererConnection,
    reportClipboardError: (window, error) => {
      const connectionId = connections.forNative(window.webContents.id);
      if (connectionId === undefined) return;
      clientEvents.sendTo(connectionId, {
        type: "notification",
        title: "Could not copy to clipboard",
        message: electronError(error).message,
        tone: "error",
      });
    },
  });

  const centerTrafficLights = (window: BrowserWindow, titleBarHeight: number) => {
    if (process.platform === "darwin")
      window.setWindowButtonPosition(trafficLightPosition(titleBarHeight));
  };

  const loadRenderer = async (window: BrowserWindow) => {
    try {
      if (environment.rendererUrl) await window.loadURL(environment.rendererUrl);
      else await window.loadFile(options.rendererPath);
    } catch (error) {
      // Closing or quitting mid-load aborts navigation; that is not an application failure.
      if (!window.isDestroyed()) throw error;
    }
  };

  const connectionForWindow = (window: BrowserWindow) => {
    const id = connections.forNative(window.webContents.id);
    if (id === undefined) throw new Error("Window client connection missing");
    return id;
  };
  const closeFullscreenSurfaceForWindow = (window: BrowserWindow) => {
    const surfaceIds = fullscreenSurfaces.get(connectionForWindow(window));
    const surfaceId = surfaceIds ? Array.from(surfaceIds).at(-1) : undefined;
    if (!surfaceId) return false;
    clientEvents.sendTo(connectionForWindow(window), {
      type: "fullscreen-surface-close-requested",
      surfaceId,
    });
    return true;
  };

  const fullscreenSurfaceChanges = () =>
    Stream.callback<{ readonly connectionId: number; readonly open: boolean }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (state: { readonly connectionId: number; readonly open: boolean }) =>
            Queue.offerUnsafe(queue, state);
          fullscreenSurfaceListeners.add(listener);
          return listener;
        }),
        (listener) => Effect.sync(() => fullscreenSurfaceListeners.delete(listener)),
      ),
    );

  /** For windows without a workspace: the drop-down overlay and artifacts. */
  const connectWindow = (window: BrowserWindow, openedBy?: number) => {
    markCakeWindow(window.webContents);
    const nativeId = window.webContents.id;
    const ownerId = connections.desktop(nativeId, openedBy);
    installWindowResponsivenessDiagnostics(window, ownerId, reportWindow);
    installContentGuards(window);
    window.on("closed", () => {
      clientWorkspaces.releaseConnection(ownerId);
      connections.release(ownerId);
      if (!applicationQuitting) lifecycle().onWindowClosed(ownerId, undefined, nativeId);
    });
  };

  /** Shared by every window: no popups, no foreign navigation, and the native edit/spelling
   * context menu. */
  const installContentGuards = (window: BrowserWindow) => {
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    contextMenus.installEditMenu(window);
    window.webContents.on("will-navigate", (event, url) => {
      if (!shouldAllowNavigation(window.webContents.getURL(), url, environment.rendererUrl))
        event.preventDefault();
    });
  };

  const createWindow = () => {
    const startupWindow = !startupWindowCreated;
    startupWindowCreated = true;
    if (startupWindow) reportStartup("window-create-start");
    const browserWindowOptions = {
      width: 1180,
      height: 820,
      minWidth: 760,
      minHeight: 560,
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      backgroundColor: "#15191d",
      icon: options.cakeIconPath,
      webPreferences: {
        preload: options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    } as const;
    const window = new BrowserWindow({
      ...(process.platform === "darwin"
        ? {
            ...browserWindowOptions,
            trafficLightPosition: trafficLightPosition(CAKE_TITLE_BAR_HEIGHT),
          }
        : browserWindowOptions),
      ...(environment.smoke ? { show: false } : null),
    });
    markCakeWindow(window.webContents);
    const nativeId = window.webContents.id;
    const ownerId = connections.desktop(nativeId);
    if (startupWindow) reportStartup("window-created");
    installWindowResponsivenessDiagnostics(window, ownerId, reportWindow);
    installRendererDiagnostics(
      window,
      (crash) => {
        reportCrash({ window: ownerId, ...crash });
        failedRenderers.add(ownerId);
        for (const listener of fullscreenSurfaceListeners)
          listener({ connectionId: ownerId, open: true });
      },
      startupWindow
        ? makeRendererStartupReceiver(({ phase, rendererElapsedMs }) =>
            reportStartup(phase, { rendererElapsedMs }),
          )
        : undefined,
    );
    if (startupWindow) {
      window.webContents.once("dom-ready", () => reportStartup("window-dom-ready"));
      window.webContents.once("did-finish-load", () => reportStartup("window-load-finished"));
    }
    window.webContents.on("did-start-navigation", (event) => {
      if (!event.isMainFrame || event.isSameDocument || !failedRenderers.delete(ownerId)) return;
      for (const listener of fullscreenSurfaceListeners)
        listener({ connectionId: ownerId, open: Boolean(fullscreenSurfaces.get(ownerId)?.size) });
    });
    windows.set(window.id, window);
    lastFocusedWindow = window;
    window.on("focus", () => {
      lastFocusedWindow = window;
      try {
        capture.activate(window);
      } catch (error) {
        clientEvents.sendTo(connectionForWindow(window), {
          type: "notification",
          title: "Screen capture shortcut unavailable",
          message: error instanceof Error ? error.message : String(error),
          tone: "error",
        });
      }
    });
    installContentGuards(window);
    installOverlayHotkeyInput(window);
    window.webContents.on("render-process-gone", () => {
      fullscreenSurfaces.delete(ownerId);
    });
    window.on("close", (event) => {
      if (applicationQuitting || approvedCloses.delete(ownerId)) {
        disposeWindowResponsivenessDiagnostics(window);
        return;
      }
      if (failedRenderers.has(ownerId)) return;
      if (closeFullscreenSurfaceForWindow(window)) {
        event.preventDefault();
        return;
      }
      if (lifecycle().backToAgentForWindow(nativeId)) {
        centerTrafficLights(window, CAKE_TITLE_BAR_HEIGHT);
        event.preventDefault();
        return;
      }
      event.preventDefault();
      if (!pendingCloses.has(ownerId)) {
        pendingCloses.add(ownerId);
        lifecycle().onWindowCloseRequested(ownerId);
      }
    });
    window.on("closed", () => {
      const workingDirectory = clientWorkspaces.workspaceForConnection(ownerId);
      capture.release(window);
      windows.delete(window.id);
      clientWorkspaces.releaseConnection(ownerId);
      connections.release(ownerId);
      fullscreenSurfaces.delete(ownerId);
      failedRenderers.delete(ownerId);
      pendingCloses.delete(ownerId);
      approvedCloses.delete(ownerId);
      if (applicationQuitting) return;
      lifecycle().onWindowClosed(ownerId, workingDirectory, nativeId);
      // macOS keeps a window-less Cake running, so the drop-down stays available from the
      // shortcut. Elsewhere a hidden overlay must not keep the process alive after the last
      // main window closes; it is recreated on demand if sharing keeps Cake running.
      if (windows.size === 0 && process.platform !== "darwin") overlay.destroyWindow();
    });
    void loadRenderer(window);
    return window;
  };

  const onActivate = () => {
    if (!stopped && windows.size === 0) createWindow();
  };
  const bringForward = (window: BrowserWindow) => {
    if (environment.smoke) return;
    // The overlay is a non-activating panel, so Cake may not be the active app yet.
    if (process.platform === "darwin") options.application.focus({ steal: true });
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  /** A newly created window subscribes once its renderer starts; retry briefly. */
  const sendWhenReady = (window: BrowserWindow, event: CakeEvent) => {
    let attempts = 0;
    const deliver = () => {
      if (window.isDestroyed()) return;
      const delivered = clientEvents.sendTo(connectionForWindow(window), event);
      if (!delivered && ++attempts < 60) setTimeout(deliver, 250);
    };
    deliver();
  };
  const cakeMenuItem = (destination: CakeMenuDestination): MenuItemConstructorOptions => ({
    label: cakeMenuLabels[destination],
    click: () => {
      if (stopped) return;
      overlay.hide();
      const window = currentWindow() ?? createWindow();
      bringForward(window);
      sendWhenReady(window, { type: "cake-menu-requested", destination });
    },
  });
  let overlayMenuAccelerator = captureAccelerator(DEFAULT_CAKE_CHAT_OVERLAY_SHORTCUT);
  const installApplicationMenu = () => {
    const windowMenuTail: MenuItemConstructorOptions[] =
      process.platform === "darwin"
        ? [{ type: "separator" }, { role: "front" }]
        : [{ role: "close" }];
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: "Cake",
          submenu: [
            { role: "about", label: "About Cake" },
            updates.menuItem,
            { type: "separator" },
            { ...cakeMenuItem("settings"), accelerator: "CommandOrControl+," },
            { type: "separator" },
            cakeMenuItem("artifacts"),
            cakeMenuItem("automations"),
            cakeMenuItem("activity-history"),
            cakeMenuItem("plan-usage"),
            ...(options.remote ? [] : [cakeMenuItem("browser-sharing")]),
            { type: "separator" },
            { role: "services", submenu: [] },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        },
        { role: "fileMenu" },
        { role: "editMenu" },
        { role: "viewMenu" },
        ...(environment.rendererUrl || environment.manualReload
          ? [
              {
                label: "Developer",
                submenu: [
                  ...(environment.rendererUrl
                    ? [
                        {
                          label: "Toggle Developer Tools",
                          accelerator:
                            process.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I",
                          click: () =>
                            BrowserWindow.getFocusedWindow()?.webContents.toggleDevTools(),
                        } satisfies MenuItemConstructorOptions,
                      ]
                    : []),
                  ...(environment.manualReload
                    ? [
                        {
                          label: "Reload Cake",
                          click: () => BrowserWindow.getFocusedWindow()?.webContents.reload(),
                        } satisfies MenuItemConstructorOptions,
                      ]
                    : []),
                ],
              } satisfies MenuItemConstructorOptions,
            ]
          : []),
        {
          label: "Window",
          submenu: [
            { label: "New Cake Window", click: () => createWindow() },
            { role: "minimize" },
            { role: "zoom" },
            { type: "separator" },
            {
              label: "Toggle Agent / VS Code",
              click: () => {
                const focused = BrowserWindow.getFocusedWindow();
                const target =
                  focused && windows.has(focused.id) ? focused : [...windows.values()].at(-1);
                if (target)
                  clientEvents.sendTo(connectionForWindow(target), {
                    type: "embedded-editor-toggle-mode-requested",
                  });
              },
            },
            {
              id: "cake-chat-overlay",
              label: "Drop-down Cake Chat",
              accelerator: overlayMenuAccelerator || undefined,
              click: (_item, _window, event) => {
                if (event.triggeredByAccelerator) overlay.invokeLocalShortcut();
                else overlay.invoke();
              },
            },
            {
              label: "Toggle Terminal",
              click: () => {
                const focused = BrowserWindow.getFocusedWindow();
                const target =
                  focused && windows.has(focused.id) ? focused : [...windows.values()].at(-1);
                if (!target) return;
                clientEvents.sendTo(connectionForWindow(target), {
                  type: "terminal-toggle-requested",
                });
              },
            },
            ...windowMenuTail,
          ],
        },
      ]),
    );
  };
  const configureApplicationBranding = () => {
    installApplicationMenu();
    // Setting the icon takes about 100 ms, and a hidden application shows none.
    if (process.platform === "darwin" && options.application.dock?.isVisible()) {
      const icon = nativeImage.createFromPath(options.cakeIconPath);
      if (!icon.isEmpty()) options.application.dock.setIcon(icon);
    }
  };

  /** The first button keeps the window. */
  const confirmLoss = Effect.fn("Electron.confirmLoss")(function* (
    window: BrowserWindow,
    question: Pick<MessageBoxOptions, "title" | "message" | "detail" | "buttons">,
  ) {
    const options = { ...question, type: "warning", defaultId: 0, cancelId: 0 } as const;
    const inOverlay = overlay.owns(window);
    const lose = yield* Effect.tryPromise({
      try: () => {
        // The drop-down hides once it loses the keyboard, and would take the question with it.
        return inOverlay ? dialog.showMessageBox(options) : dialog.showMessageBox(window, options);
      },
      catch: electronError,
    }).pipe(
      Effect.map(({ response }) => response === 1),
      Effect.catch((failure) =>
        Effect.logError("Could not confirm the loss of unsaved work", failure).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (!lose && inOverlay) overlay.show();
    return lose;
  });
  const prepareWindowClose = Effect.fn("Electron.prepareWindowClose")(function* (
    window: BrowserWindow,
    quitting: boolean,
    unattended = false,
  ) {
    if (window.isDestroyed() || failedRenderers.has(connectionForWindow(window))) return true;
    return yield* lifecycle()
      .flushWindowState(connectionForWindow(window), !quitting)
      .pipe(
        Effect.flatMap(({ recordings = [], leftView }) => {
          if (leftView) return Effect.succeed(false);
          // Closing one window asks in its page. Quitting destroys the windows without that.
          if (!recordings.length || !quitting) return Effect.succeed(true);
          if (unattended)
            return Effect.logWarning("An open widget recording ended with the restart").pipe(
              Effect.as(true),
            );
          if (!overlay.owns(window)) bringForward(window);
          const widgets = recordings.map((title) => `“${title.slice(0, 80)}”`);
          const [only] = widgets;
          return confirmLoss(window, {
            title: "Recording not sent",
            message:
              widgets.length === 1
                ? `Quit and lose the recording in ${only}?`
                : `Quit and lose the recordings in ${new Intl.ListFormat("en").format(widgets)}?`,
            detail: "Keep Cake open to send what was recorded.",
            buttons: ["Keep open", "Quit and discard"],
          });
        }),
        Effect.catch((error) => {
          if (unattended)
            return Effect.logWarning(
              "Window state could not be saved before the restart",
              error,
            ).pipe(Effect.as(true));
          return confirmLoss(window, {
            title: "Window state could not be saved",
            message: quitting
              ? "Quit without saving the latest window settings?"
              : "Close without saving the latest window settings?",
            detail: error.message,
            buttons: ["Keep open", quitting ? "Quit without saving" : "Close without saving"],
          });
        }),
      );
  });

  const service = Electron.of({
    configureScreenCapture: Effect.fn("Electron.configureScreenCapture")((connectionId, settings) =>
      Effect.try({
        try: () => {
          const owner = BrowserWindow.fromWebContents(requireRendererConnection(connectionId));
          if (!owner || !windows.has(owner.id))
            throw new Error("Screen capture settings require a Cake window");
          capture.configure(owner, settings);
          return {};
        },
        catch: electronError,
      }),
    ),
    configureCakeChatOverlay: Effect.fn("Electron.configureCakeChatOverlay")(
      (connectionId, settings) =>
        Effect.try({
          try: () => {
            requireRendererConnection(connectionId);
            overlay.configure(settings);
            const accelerator = captureAccelerator(settings.shortcut);
            if (accelerator !== overlayMenuAccelerator) {
              overlayMenuAccelerator = accelerator;
              // Electron's menu items keep the accelerator they were built with.
              installApplicationMenu();
            }
            return {};
          },
          catch: electronError,
        }),
    ),
    showCakeChatOverlay: Effect.fn("Electron.showCakeChatOverlay")((connectionId, request) =>
      Effect.try({
        try: () => {
          requireRendererConnection(connectionId);
          overlay.show(request);
          return {};
        },
        catch: electronError,
      }),
    ),
    hideCakeChatOverlay: Effect.fn("Electron.hideCakeChatOverlay")((connectionId) =>
      Effect.try({
        try: () => {
          requireRendererConnection(connectionId);
          overlay.hide();
          return {};
        },
        catch: electronError,
      }),
    ),
    resizeCakeChatOverlay: Effect.fn("Electron.resizeCakeChatOverlay")((connectionId, request) =>
      Effect.try({
        try: () => {
          const owner = BrowserWindow.fromWebContents(requireRendererConnection(connectionId));
          if (!owner || !overlay.owns(owner))
            throw new Error("Resizing drop-down Cake Chat requires its overlay window");
          overlay.resize(request.height);
          return {};
        },
        catch: electronError,
      }),
    ),
    showMainWindow: Effect.fn("Electron.showMainWindow")((connectionId, request) =>
      Effect.try({
        try: () => {
          requireRendererConnection(connectionId);
          if (stopped) throw new Error("Cake is shutting down");
          overlay.hide();
          const window = windows.values().next().value ?? createWindow();
          bringForward(window);
          const { link } = request;
          if (link) sendWhenReady(window, { type: "cake-link-open-requested", link });
          return {};
        },
        catch: electronError,
      }),
    ),
    openArtifactWindow: Effect.fn("Electron.openArtifactWindow")((connectionId, target) =>
      Effect.try({
        try: () => {
          requireRendererConnection(connectionId);
          return artifactWindows.open(target, connectionId);
        },
        catch: electronError,
      }),
    ),
    startScreenCapture: Effect.fn("Electron.startScreenCapture")((connectionId, routing) =>
      Effect.tryPromise({
        try: async (signal) => {
          const owner = BrowserWindow.fromWebContents(requireRendererConnection(connectionId));
          if (owner && overlay.owns(owner)) {
            // Take the drop-down out of the still, then bring it back with the attachment.
            overlay.hide();
            await new Promise((resolve) => setTimeout(resolve, OVERLAY_HIDE_SETTLE_MS));
            try {
              return await capture.start(owner, routing, signal);
            } finally {
              if (!stopped && !owner.isDestroyed()) overlay.show();
            }
          }
          if (!owner || !windows.has(owner.id))
            throw new Error("Screen capture requires a Cake window");
          return capture.start(owner, routing, signal);
        },
        catch: electronError,
      }),
    ),
    screenCaptureState: Effect.fn("Electron.screenCaptureState")((connectionId) =>
      Effect.try({
        try: () => capture.state(requireRendererConnection(connectionId).id),
        catch: electronError,
      }),
    ),
    copyScreenCapture: Effect.fn("Electron.copyScreenCapture")((connectionId, request) =>
      Effect.tryPromise({
        try: async () => {
          await capture.copy(requireRendererConnection(connectionId).id, request);
          return {};
        },
        catch: electronError,
      }),
    ),
    copyImage: Effect.fn("Electron.copyImage")((connectionId, request) =>
      Effect.tryPromise({
        try: async () => {
          requireRendererConnection(connectionId);
          const image = nativeImage.createFromDataURL(request.dataUrl);
          if (image.isEmpty()) throw new Error("This image could not be decoded for copying.");
          await clipboard.write([
            new ClipboardItem({
              "image/png": new Blob([new Uint8Array(image.toPNG())], { type: "image/png" }),
            }),
          ]);
          return {};
        },
        catch: electronError,
      }),
    ),
    finishScreenCapture: Effect.fn("Electron.finishScreenCapture")(
      (connectionId, { capture: submission, ...completion }) =>
        Effect.tryPromise({
          try: async () => {
            await capture.finish(
              requireRendererConnection(connectionId).id,
              submission,
              completion,
            );
            return {};
          },
          catch: electronError,
        }),
    ),
    respondScreenCaptureAttachment: Effect.fn("Electron.respondScreenCaptureAttachment")(
      (connectionId, { requestId, error }) =>
        Effect.try({
          try: () => {
            capture.respondToAttachment(
              requireRendererConnection(connectionId).id,
              requestId,
              error,
            );
            return {};
          },
          catch: electronError,
        }),
    ),
    chooseProject: Effect.fn("Electron.chooseProject")(function* (connectionId) {
      const sender = yield* Effect.try({
        try: () => requireRendererConnection(connectionId),
        catch: electronError,
      });
      const owner = BrowserWindow.fromWebContents(sender);
      if (!owner) return {};
      const path = yield* Effect.tryPromise({
        try: async () => {
          const result = await dialog.showOpenDialog(owner, { properties: ["openDirectory"] });
          const selected = result.canceled ? undefined : result.filePaths[0];
          if (!selected) return undefined;
          const canonical = await realpath(selected);
          if (!(await stat(canonical)).isDirectory()) throw new Error("Choose a project folder");
          return canonical;
        },
        catch: electronError,
      });
      if (path) yield* lifecycle().allowProjectPath(path);
      return { path };
    }),
    openExternalUrl: Effect.fn("Electron.openExternalUrl")(function* (_connectionId, request) {
      return yield* Effect.tryPromise({
        try: async () => {
          const url = new URL(request.url);
          if (url.protocol !== "https:" && url.protocol !== "http:")
            throw new Error("External links must use HTTP or HTTPS");
          await shell.openExternal(url.href);
          return {};
        },
        catch: electronError,
      });
    }),
    openLinkedFile: Effect.fn("Electron.openLinkedFile")((connectionId, { token, action }) =>
      Effect.tryPromise({
        try: async () => {
          const sender = requireRendererConnection(connectionId);
          if (options.remote) {
            // The path belongs to the other computer. Here it could name a different file.
            if (action !== "download") throw new Error("This file is on another computer");
            sender.downloadURL(linkedFileAddress(linkedFileHost(options.remote), token, true));
            return { shownIn: "download" as const };
          }
          if (action === "open") return { shownIn: await openInDefaultApp(token) };
          await showInFinder(token);
          return { shownIn: "finder" as const };
        },
        catch: electronError,
      }),
    ),
    showNotification: Effect.fn("Electron.showNotification")(function* (connectionId, request) {
      yield* Effect.try({
        try: () => requireRendererConnection(connectionId),
        catch: electronError,
      });
      return yield* Effect.try({
        try: () => {
          if (!Notification.isSupported())
            throw new Error("Native system notifications are not supported");
          new Notification({
            title: request.title,
            body: request.body,
            id: request.id,
            groupId: request.groupId,
          }).show();
          return {};
        },
        catch: electronError,
      });
    }),
    ...contextMenus.operations,
    setFullscreenSurfaceOpen: Effect.fn("Electron.setFullscreenSurfaceOpen")(
      function* (connectionId, request) {
        yield* Effect.try({
          try: () => requireRendererConnection(connectionId),
          catch: electronError,
        });
        let surfaceIds = fullscreenSurfaces.get(connectionId);
        const wasOpen = failedRenderers.has(connectionId) || Boolean(surfaceIds?.size);
        if (request.open) {
          if (!surfaceIds) {
            surfaceIds = new Set();
            fullscreenSurfaces.set(connectionId, surfaceIds);
          }
          surfaceIds.add(request.surfaceId);
        } else if (surfaceIds) {
          surfaceIds.delete(request.surfaceId);
          if (surfaceIds.size === 0) fullscreenSurfaces.delete(connectionId);
        }
        const open =
          failedRenderers.has(connectionId) || Boolean(fullscreenSurfaces.get(connectionId)?.size);
        if (open !== wasOpen)
          for (const listener of fullscreenSurfaceListeners) listener({ connectionId, open });
        return { requestId: request.requestId };
      },
    ),
    start: Effect.fn("Electron.start")((nextLifecycle) =>
      Effect.sync(() => {
        windowLifecycle = nextLifecycle;
        stopped = false;
        applicationQuitting = false;
        if (environment.smoke && process.platform === "darwin" && options.application.dock)
          options.application.dock.hide();
        configureApplicationBranding();
        options.application.on("activate", onActivate);
        options.application.on("browser-window-focus", syncOverlayShortcut);
        options.application.on("browser-window-blur", syncOverlayShortcut);
        powerMonitor.on("lock-screen", onScreenLocked);
        powerMonitor.on("suspend", onSleep);
        createWindow();
        if (!environment.smoke) updates.start();
      }),
    ),
    focusOrCreateWindow: Effect.fn("Electron.focusOrCreateWindow")(() =>
      Effect.sync(() => {
        // A window-less instance stays alive on macOS and while sharing the desktop; a second
        // launch is the user asking for that window back rather than for a second process.
        if (stopped || !windowLifecycle) return;
        const window = windows.values().next().value;
        if (!window) {
          onActivate();
          return;
        }
        // Background tests still handle second launches, but must never activate native windows.
        if (environment.smoke) return;
        if (window.isMinimized()) window.restore();
        window.focus();
      }),
    ),
    closeWindow: Effect.fn("Electron.closeWindow")(function* (connectionId) {
      const window = [...windows.values()].find(
        (candidate) => connectionForWindow(candidate) === connectionId,
      );
      if (!window || window.isDestroyed()) return;
      try {
        if (!(yield* prepareWindowClose(window, false))) return;
        if (window.isDestroyed()) return;
        approvedCloses.add(connectionId);
        window.close();
      } finally {
        pendingCloses.delete(connectionId);
      }
    }),
    prepareToQuit: Effect.fn("Electron.prepareToQuit")(function* ({ unattended }) {
      const dropDown = overlay.existingWindow;
      for (const window of [
        ...windows.values(),
        ...artifactWindows.all,
        ...(dropDown ? [dropDown] : []),
      ])
        if (!(yield* prepareWindowClose(window, true, unattended))) return false;
      return true;
    }),
    stop: Effect.fn("Electron.stop")(() =>
      Effect.sync(() => {
        if (stopped) return;
        stopped = true;
        applicationQuitting = true;
        capture.stop();
        overlay.stop();
        artifactWindows.stop();
        updates.stop();
        if (overlayFocusSync) clearImmediate(overlayFocusSync);
        overlayFocusSync = undefined;
        options.application.removeListener("activate", onActivate);
        options.application.removeListener("browser-window-focus", syncOverlayShortcut);
        options.application.removeListener("browser-window-blur", syncOverlayShortcut);
        powerMonitor.removeListener("lock-screen", onScreenLocked);
        powerMonitor.removeListener("suspend", onSleep);
        contextMenus.stop();
        // The initial Electron quit is prevented so Effect can finalize first. Destroy the
        // renderer windows now so RPC transports and native views cannot retain the runtime.
        for (const window of windows.values()) {
          clientWorkspaces.releaseConnection(connectionForWindow(window));
          disposeWindowResponsivenessDiagnostics(window);
          if (!window.isDestroyed()) window.destroy();
        }
        fullscreenSurfaceListeners.clear();
        fullscreenSurfaces.clear();
        failedRenderers.clear();
        pendingCloses.clear();
        approvedCloses.clear();
        windows.clear();
        windowLifecycle = undefined;
      }),
    ),
    fullscreenSurfaceChanges,
    requireRendererConnection,
    windowsForWorkspace: (workingDirectory) =>
      [...windows.values()].flatMap((window) =>
        clientWorkspaces.workspaceForConnection(connectionForWindow(window)) === workingDirectory &&
        !window.isDestroyed()
          ? [[connectionForWindow(window), window] as const]
          : [],
      ),
    centerTrafficLights,
  });

  return service;
};

export const makeElectronLive = (options: ElectronLiveOptions) =>
  Layer.effect(
    Electron,
    Effect.gen(function* () {
      const clientEvents = yield* ClientEvents;
      const history = yield* Effect.serviceOption(ActivityHistory);
      const clientWorkspaces = yield* ClientWorkspaces;
      const connections = yield* ClientConnections;
      const runDiagnostic = Effect.runSyncWith(yield* Effect.context<never>());
      const flag = (name: string) =>
        Config.String(name).pipe(
          Config.withDefault(""),
          Config.map((value) => value === "1"),
          Effect.orDie,
        );
      const service = makeElectronService(
        {
          smoke: yield* flag("CAKE_ELECTRON_SMOKE"),
          rendererUrl: Option.getOrUndefined(
            yield* Config.option(Config.String("ELECTRON_RENDERER_URL")).pipe(Effect.orDie),
          ),
          manualReload: yield* flag("CAKE_MANUAL_RELOAD"),
        },
        options,
        clientEvents,
        clientWorkspaces,
        connections,
        (phase, fields) => runDiagnostic(startupDiagnostics.mark(phase, fields)),
        (record) => {
          const workspace = clientWorkspaces.workspaceForConnection(record.connectionId);
          const fields: WindowDiagnostic & { workspace?: string } = { ...record };
          if (workspace) fields.workspace = diagnosticId(workspace);
          runDiagnostic(
            record.event === "unresponsive" || record.abnormal
              ? Effect.logWarning("Cake renderer lifecycle", fields)
              : Effect.logInfo("Cake renderer lifecycle", fields),
          );
        },
        // Also when the window failed before it could connect and report by itself.
        (crash) => runDiagnostic(Effect.logWarning("Window shows its error screen", crash)),
        Option.getOrUndefined(history),
      );
      return yield* Effect.acquireRelease(Effect.succeed(service), () => service.stop());
    }),
  );
