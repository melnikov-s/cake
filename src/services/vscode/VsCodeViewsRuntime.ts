import type { EditorColorTheme } from "../../contracts/themes/color-theme";
import {
  BrowserWindow,
  session,
  WebContentsView,
  type BeforeSendResponse,
  type OnBeforeSendHeadersListenerDetails,
} from "electron";
import { Option, Schema } from "effect";
import type { CakeEvent } from "../../contracts/application/cake-rpc-contract";
import {
  projectSidebarVisibilityScript,
  VSCODE_BACKGROUND,
  VSCODE_SHELL_CONTROL_PREFIX,
  vscodeShellControlsScript,
  waitForWorkbenchLayoutScript,
} from "./vscode-view-scripts";

export interface VsCodeViewBounds {
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly projectSidebarWidth: number;
}
export interface VsCodeViewEndpoint {
  readonly workspacePath: string;
  readonly url: string;
  readonly theme: EditorColorTheme;
  /** Secret of a server on this computer. A remote backend's proxy attaches its own. */
  readonly cookie?: string;
}
interface ViewEntry extends VsCodeViewEndpoint {
  readonly view: WebContentsView;
}
const shellControl = Schema.Struct({
  type: Schema.Literals(["back-to-agent", "toggle-project-sidebar", "toggle-chat-sidebar"]),
  workspace: Schema.String,
});
const hasGeometry = (bounds: VsCodeViewBounds) => bounds.width > 0 && bounds.height > 0;

/** Native presentation only. Never resolves workspace paths or starts a server. */
export class VsCodeViewsRuntime {
  private readonly views = new Map<number, ViewEntry>();
  private readonly requestedBounds = new Map<number, VsCodeViewBounds>();
  private readonly fullscreenWindows = new Set<number>();
  private disposed = false;
  constructor(private readonly send: (nativeId: number, event: CakeEvent) => void) {}

  async open(
    nativeId: number,
    window: BrowserWindow,
    endpoint: VsCodeViewEndpoint,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    if (this.disposed || window.isDestroyed())
      throw new Error("The editor window is no longer available");
    const previous = this.views.get(nativeId);
    if (previous?.url === endpoint.url) return;
    this.closeForWindow(nativeId, false);
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        ...(endpoint.cookie ? { session: this.localEditorSession() } : null),
      },
    });
    view.setBackgroundColor(
      endpoint.theme === "light" || endpoint.theme === "dark"
        ? VSCODE_BACKGROUND[endpoint.theme]
        : (endpoint.theme.colors["editor.background"] ?? VSCODE_BACKGROUND[endpoint.theme.type]),
    );
    const entry = { ...endpoint, view };
    this.views.set(nativeId, entry);
    // The managed workbench must not navigate to another origin or open arbitrary windows.
    const address = new URL(endpoint.url);
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event, url) => {
      const target = new URL(url);
      if (target.origin !== address.origin || !target.pathname.startsWith(address.pathname))
        event.preventDefault();
    });
    // Native views paint above Cake's DOM, so an HTML edge target alone cannot
    // receive the pointer. Forward edge motion and taps; reserve no layout gutter.
    // A tap gets the same 28px target as the explicit DOM reveal button. Targets are
    // measured from the window edge: an inset editor (soft workspace surface) leaves
    // hover to the DOM gutter but still covers part of the tap target.
    let navigationAtEdge = false;
    view.webContents.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type !== "mouseMove" && mouse.type !== "mouseDown") return;
      const bounds = this.requestedBounds.get(nativeId);
      const atEdge = Boolean(
        mouse.x >= 0 &&
        bounds?.visible &&
        bounds.x + mouse.x <= (mouse.type === "mouseDown" ? 28 : 2) &&
        !this.fullscreenWindows.has(nativeId),
      );
      if (atEdge === navigationAtEdge) return;
      navigationAtEdge = atEdge;
      this.send(nativeId, {
        type: "embedded-editor-navigation-reveal",
        workspacePath: endpoint.workspacePath,
        revealed: atEdge,
      });
    });
    view.webContents.on("console-message", (event) => {
      if (!event.message.startsWith(VSCODE_SHELL_CONTROL_PREFIX)) return;
      event.preventDefault();
      let value: unknown;
      try {
        value = JSON.parse(event.message.slice(VSCODE_SHELL_CONTROL_PREFIX.length));
      } catch {
        return;
      }
      const parsed = Schema.decodeUnknownOption(shellControl)(value);
      if (Option.isNone(parsed) || parsed.value.workspace !== endpoint.workspacePath) return;
      this.send(nativeId, {
        type:
          parsed.value.type === "back-to-agent"
            ? "embedded-editor-back-to-agent"
            : parsed.value.type === "toggle-project-sidebar"
              ? "embedded-editor-toggle-sidebar"
              : "embedded-editor-toggle-chat",
        workspacePath: endpoint.workspacePath,
      });
    });
    this.applyRequestedBounds(nativeId, view);
    const closeOnAbort = () => {
      if (this.views.get(nativeId) === entry) this.closeForWindow(nativeId, false);
    };
    signal.addEventListener("abort", closeOnAbort, { once: true });
    try {
      await view.webContents.loadURL(endpoint.url);
      signal.throwIfAborted();
      await view.webContents.executeJavaScript(
        waitForWorkbenchLayoutScript(
          endpoint.theme === "light" || endpoint.theme === "dark"
            ? endpoint.theme
            : endpoint.theme.type,
        ),
      );
      signal.throwIfAborted();
      await view.webContents.executeJavaScript(
        vscodeShellControlsScript(
          endpoint.workspacePath,
          (this.requestedBounds.get(nativeId)?.x ?? 0) > 0,
        ),
      );
      signal.throwIfAborted();
      if (this.disposed || window.isDestroyed() || this.views.get(nativeId) !== entry)
        throw new Error("The editor window is no longer available");
      window.contentView.addChildView(view);
      this.applyRequestedBounds(nativeId, view);
    } catch (error) {
      closeOnAbort();
      throw error;
    } finally {
      signal.removeEventListener("abort", closeOnAbort);
    }
  }

  /**
   * Attaches each local server's secret to requests for exactly that server. A stored cookie
   * would also reach every other port of 127.0.0.1. The separate session keeps Cake's own
   * pages and the widgets in them from being authorized.
   */
  private localEditorSession() {
    const editorSession = session.fromPartition("cake-editor");
    editorSession.webRequest.onBeforeSendHeaders(this.authorizeRequest);
    return editorSession;
  }

  private readonly authorizeRequest = (
    details: OnBeforeSendHeadersListenerDetails,
    callback: (response: BeforeSendResponse) => void,
  ) => {
    const { host } = new URL(details.url);
    const cookie = [...this.views.values()].find(
      (entry) => new URL(entry.url).host === host,
    )?.cookie;
    if (!cookie) {
      callback({});
      return;
    }
    const stored = details.requestHeaders.Cookie;
    callback({
      requestHeaders: {
        ...details.requestHeaders,
        Cookie: stored ? `${cookie}; ${stored}` : cookie,
      },
    });
  };

  updateBounds(nativeId: number, requested: VsCodeViewBounds) {
    const previous = this.requestedBounds.get(nativeId);
    const bounds =
      hasGeometry(requested) || !previous ? requested : { ...previous, visible: requested.visible };
    this.requestedBounds.set(nativeId, bounds);
    const entry = this.views.get(nativeId);
    if (!entry) return;
    if ((previous?.x ?? 0) > 0 !== bounds.x > 0)
      void entry.view.webContents
        .executeJavaScript(projectSidebarVisibilityScript(bounds.x > 0))
        .catch(() => undefined);
    this.applyRequestedBounds(nativeId, entry.view);
  }

  setFullscreenSurfaceOpen(nativeId: number, open: boolean) {
    if (open) this.fullscreenWindows.add(nativeId);
    else this.fullscreenWindows.delete(nativeId);
    const entry = this.views.get(nativeId);
    if (entry) this.applyRequestedBounds(nativeId, entry.view);
  }

  private applyRequestedBounds(nativeId: number, view: WebContentsView) {
    const bounds = this.requestedBounds.get(nativeId);
    view.setVisible(
      Boolean(
        bounds && !this.fullscreenWindows.has(nativeId) && bounds.visible && hasGeometry(bounds),
      ),
    );
    if (!bounds || !hasGeometry(bounds)) return;
    view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
  }

  backToAgentForWindow(nativeId: number) {
    const entry = this.views.get(nativeId);
    const bounds = this.requestedBounds.get(nativeId);
    if (!entry || !bounds?.visible) return false;
    this.updateBounds(nativeId, { ...bounds, visible: false });
    this.send(nativeId, {
      type: "embedded-editor-back-to-agent",
      workspacePath: entry.workspacePath,
    });
    return true;
  }

  closeForWindow(nativeId: number, forgetBounds = true) {
    if (forgetBounds) {
      this.fullscreenWindows.delete(nativeId);
      this.requestedBounds.delete(nativeId);
    }
    const entry = this.views.get(nativeId);
    if (!entry) return;
    this.views.delete(nativeId);
    const window = BrowserWindow.getAllWindows().find(
      (candidate) => candidate.webContents.id === nativeId,
    );
    if (window && !window.isDestroyed()) window.contentView.removeChildView(entry.view);
    // Removing a WebContentsView does not destroy its WebContents or release network connections.
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  disposeAll() {
    this.disposed = true;
    for (const nativeId of this.views.keys()) this.closeForWindow(nativeId);
    this.requestedBounds.clear();
    this.fullscreenWindows.clear();
  }
}
