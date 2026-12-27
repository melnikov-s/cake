import { app, BrowserWindow, protocol, session } from "electron";
import { inlineWidgetScheme } from "../services/widgets/inline-widget-document-registry";
import { extensionCompanionScheme } from "../services/pi/runtime/extension-companion-module-registry";

let closed: (() => void) | undefined;

/** Whether a test closed only its profile, so the finished application must not exit. */
export function keepProcessForNextProfile() {
  if (!closed) return false;
  closed();
  closed = undefined;
  return true;
}

/**
 * Lets tests share one Electron process and still each get a new Cake. Closing the profile quits
 * the application as usual, down to its runtime; opening one starts it again on other
 * directories. Only the process, its loaded modules and Chromium's own state stay.
 * `tests/electron/fixtures/shared-cake.ts` is the caller.
 */
export function installProfileSmokeFixture(start: () => void) {
  let launched: Record<string, string | undefined> = {};
  Object.assign(globalThis, {
    async cakeSmokeCloseProfile() {
      await new Promise<void>((resolve) => {
        closed = resolve;
        app.quit();
      });
      // Cake closes only its own windows.
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
      // They kept the finished application from exiting; now a real quit must work.
      app.removeAllListeners("before-quit");
      protocol.unhandle(inlineWidgetScheme);
      protocol.unhandle(extensionCompanionScheme);
      app.releaseSingleInstanceLock();
      // Chromium keeps the first profile's directory for the life of the process.
      await session.defaultSession.clearStorageData();
    },
    cakeSmokeOpenProfile(environment: Record<string, string>) {
      for (const [name, value] of Object.entries(launched))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      launched = Object.fromEntries(
        Object.keys(environment).map((name) => [name, process.env[name]]),
      );
      Object.assign(process.env, environment);
      start();
    },
  });
}
