import { app, BrowserWindow, WebContentsView, webContents } from "electron";
import { BrowserRuntime } from "../../src/services/browser/BrowserRuntime";

async function start() {
  const window = new BrowserWindow({ show: false });
  const owner = window.webContents.id;
  const runtime = new BrowserRuntime({ emit: () => {} });
  window.on("closed", () => runtime.closeForWindow(owner));
  app.on("window-all-closed", () => {});

  let cancel: AbortController | undefined;
  let pending: Promise<string> | undefined;
  const resourceCounts = (...sessions: string[]) => {
    const views = webContents.getAllWebContents().filter((contents) => contents.id !== owner);
    return {
      addressable: sessions.filter((id) => {
        try {
          runtime.state(id);
          return true;
        } catch {
          return false;
        }
      }),
      attached: window.isDestroyed()
        ? 0
        : window.contentView.children.filter((view) => view instanceof WebContentsView).length,
      contents: views.length,
      rendererPids: [...new Set(views.map((view) => view.getOSProcessId()).filter(Boolean))],
    };
  };

  const fixture = {
    open: (id: string, url?: string, startupUrl?: string) =>
      runtime.open(owner, window, id, url, undefined, startupUrl),
    close: (id: string) => {
      try {
        runtime.closeSession(owner, id);
        return "closed";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    runAutomation: (id: string) => {
      cancel = new AbortController();
      pending = runtime
        .sendCdp(
          id,
          "Runtime.evaluate",
          {
            expression: "new Promise(() => {})",
            awaitPromise: true,
          },
          cancel.signal,
        )
        .then(
          () => "completed",
          (error: Error) => error.name,
        );
    },
    closeWindow: () => window.close(),
    begin: (operation: "open" | "navigate", id: string, url: string) => {
      cancel = new AbortController();
      pending = (
        operation === "open"
          ? runtime.open(owner, window, id, url, cancel.signal)
          : runtime.navigate(owner, id, url, cancel.signal)
      ).then(
        () => "completed",
        (error: Error) => (error.name === "AbortError" ? error.name : error.message),
      );
    },
    abort: () => {
      cancel?.abort();
      return pending;
    },
    finish: () => pending,
    resourceCounts,
  };

  Object.assign(globalThis, { browserLifetimeFixture: fixture });
  await window.loadURL("about:blank");
  return fixture;
}

export type BrowserLifetimeFixture = Awaited<ReturnType<typeof start>>;

void app.whenReady().then(start);
