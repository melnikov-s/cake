import { BrowserWindow } from "electron";
import {
  ARTIFACT_WINDOW_ATTACHMENT_QUERY,
  ARTIFACT_WINDOW_CHAT_QUERY,
  ARTIFACT_WINDOW_CHAT_TITLE_QUERY,
  ARTIFACT_WINDOW_QUERY,
  ARTIFACT_WINDOW_STATE_QUERY,
  type ArtifactWindowTarget,
} from "../../contracts/artifacts/artifact-window";
import { disposeWindowResponsivenessDiagnostics } from "./window-responsiveness-diagnostics";

// A second chat cannot inherit a window's in-progress annotations or its Send destination.
const windowKey = ({ lineageId, sessionId }: ArtifactWindowTarget) =>
  JSON.stringify([lineageId, sessionId]);

interface ArtifactWindowsOptions {
  readonly preloadPath: string;
  readonly rendererPath: string;
  readonly rendererUrl?: string;
  readonly iconPath: string;
  /** Background tests load the renderer without presenting native windows. */
  readonly hidden: boolean;
  /** Installs shared navigation guards and the renderer connection lifecycle. */
  readonly prepareWindow: (window: BrowserWindow, openedBy: number) => void;
}

/**
 * Windows that show one artifact and nothing else. They are ordinary windows, so the user can move
 * them to another display, resize them and make them full screen. They end with this run of Cake.
 */
export class ArtifactWindows {
  private readonly windows = new Map<
    string,
    { readonly window: BrowserWindow; target: ArtifactWindowTarget }
  >();
  private stopped = false;

  constructor(private readonly options: ArtifactWindowsOptions) {}

  open(target: ArtifactWindowTarget, openedBy: number) {
    if (this.stopped) throw new Error("Cake is shutting down");
    const key = windowKey(target);
    const unbound = windowKey({ lineageId: target.lineageId });
    const existing = this.windows.get(key) ?? this.windows.get(unbound);
    if (existing) {
      // Saved state is read through a chat or a pinned widget. A window without either gets it now.
      if (
        !existing.target.sessionId &&
        (target.sessionId || (target.attachmentId && !existing.target.attachmentId))
      ) {
        this.windows.delete(unbound);
        this.windows.set(key, existing);
        existing.target = { ...existing.target, ...target };
        this.load(existing.window, existing.target);
      }
      this.bringToFront(existing.window);
      return { alreadyOpen: true };
    }
    const window = this.create(target, openedBy);
    this.bringToFront(window);
    return { alreadyOpen: false };
  }

  get all() {
    return [...this.windows.values()].map(({ window }) => window);
  }

  stop() {
    this.stopped = true;
    for (const { window } of this.windows.values()) {
      disposeWindowResponsivenessDiagnostics(window);
      if (!window.isDestroyed()) window.destroy();
    }
    this.windows.clear();
  }

  /** Never takes the keyboard from the chat; only the user's own click or pen does that. */
  private bringToFront(window: BrowserWindow) {
    if (this.options.hidden) return;
    const focused = BrowserWindow.getFocusedWindow();
    const minimized = window.isMinimized();
    if (minimized) window.restore();
    window.showInactive();
    // macOS gives a window that leaves the Dock the keyboard.
    if (minimized && focused && focused !== window) focused.focus();
  }

  private create(target: ArtifactWindowTarget, openedBy: number) {
    const window = new BrowserWindow({
      show: false,
      // The content of an iPad on its side.
      width: 1180,
      height: 820,
      useContentSize: true,
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      minWidth: 320,
      minHeight: 240,
      // The first stroke in a window without focus already draws.
      acceptFirstMouse: true,
      backgroundColor: "#15191d",
      icon: this.options.iconPath,
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        focusOnNavigation: false,
      },
    });
    const entry = { window, target };
    this.windows.set(windowKey(target), entry);
    window.on("close", () => disposeWindowResponsivenessDiagnostics(window));
    window.on("closed", () => {
      this.windows.delete(windowKey(entry.target));
    });
    this.options.prepareWindow(window, openedBy);
    this.load(window, target);
    return window;
  }

  private load(
    window: BrowserWindow,
    { lineageId, sessionId, chatTitle, stateSessionId, attachmentId }: ArtifactWindowTarget,
  ) {
    const query = {
      [ARTIFACT_WINDOW_QUERY]: lineageId,
      ...(sessionId ? { [ARTIFACT_WINDOW_CHAT_QUERY]: sessionId } : null),
      ...(chatTitle ? { [ARTIFACT_WINDOW_CHAT_TITLE_QUERY]: chatTitle } : null),
      ...(stateSessionId ? { [ARTIFACT_WINDOW_STATE_QUERY]: stateSessionId } : null),
      ...(attachmentId ? { [ARTIFACT_WINDOW_ATTACHMENT_QUERY]: attachmentId } : null),
    };
    const url = this.options.rendererUrl ? new URL(this.options.rendererUrl) : undefined;
    for (const [name, value] of Object.entries(query)) url?.searchParams.set(name, value);
    const loading = url
      ? window.loadURL(url.href)
      : window.loadFile(this.options.rendererPath, { query });
    // Closing or loading again ends a load early; that is not an application failure.
    void loading.catch((error: unknown) => {
      if (!window.isDestroyed()) console.error("[cake] Artifact window did not load", error);
    });
  }
}
