import { WebContentsView, type BrowserWindow } from "electron";
import { codeLocations } from "../../utils/safe-error";

/** Console output remains in DevTools; mirror errors to stderr without depending on backend RPC. */
export function installRendererDiagnostics(
  window: BrowserWindow,
  onCrash: (crash: { readonly phase: string; readonly at?: string }) => void,
  onStartupTiming?: (message: string) => void,
) {
  window.webContents.on("console-message", (event) => {
    // Chromium can deliver a queued message after the window is destroyed; reading its contents
    // then throws, and an uncaught error here ends the main process and all background work.
    if (window.isDestroyed()) return;
    if (event.frame === window.webContents.mainFrame) onStartupTiming?.(event.message);
    if (event.level !== "error") return;
    console.error(
      `[cake.renderer:${window.webContents.id}] ${event.message}\n${event.sourceId}:${event.lineNumber}`,
    );
    if (event.frame !== window.webContents.mainFrame) return;
    if (
      !event.message.startsWith("[cake] Renderer crashed:") &&
      !event.message.startsWith("[cake] Startup failed")
    )
      return;
    // The message quotes the error, so only the place in Cake's code goes to the log.
    const at = codeLocations(event.message)[0];
    onCrash({
      phase: event.message.startsWith("[cake] Startup") ? "startup" : "render",
      ...(at ? { at } : null),
    });
    // Native WebContentsViews paint above the renderer, including its HTML top layer.
    for (const child of window.contentView.children)
      if (child instanceof WebContentsView && child.webContents !== window.webContents)
        child.setVisible(false);
    if (process.env.CAKE_ELECTRON_SMOKE !== "1") {
      window.show();
      window.moveTop();
    }
  });
}
