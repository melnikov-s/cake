import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { installRendererDiagnostics } from "../../../src/services/electron/renderer-diagnostics";

vi.mock("electron", () => ({ WebContentsView: class {} }));
afterEach(() => vi.restoreAllMocks());

it("ignores console messages delivered after the window is destroyed", () => {
  const mainFrame = {};
  const contents = Object.assign(new EventEmitter(), { id: 7, mainFrame });
  let destroyed = false;
  const window = {
    isDestroyed: () => destroyed,
    get webContents() {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return contents;
    },
  };
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const timing = vi.fn<(message: string) => void>();
  // SAFETY: diagnostics read only these members for an ordinary console message.
  installRendererDiagnostics(window as unknown as BrowserWindow, () => undefined, timing);
  const message = {
    frame: mainFrame,
    level: "error",
    message: "late",
    sourceId: "a",
    lineNumber: 1,
  };
  contents.emit("console-message", message);
  destroyed = true;
  expect(() => contents.emit("console-message", message)).not.toThrow();
  expect(timing).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(1);
});

it("reports where a window crashed, not what the error says", () => {
  const mainFrame = {};
  const window = {
    isDestroyed: () => false,
    contentView: { children: [] },
    show: () => undefined,
    moveTop: () => undefined,
    webContents: Object.assign(new EventEmitter(), { id: 7, mainFrame }),
  };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const crashed = vi.fn<(crash: object) => void>();
  // SAFETY: diagnostics read only these members for an ordinary console message.
  installRendererDiagnostics(window as unknown as BrowserWindow, crashed);
  window.webContents.emit("console-message", {
    frame: mainFrame,
    level: "error",
    message:
      "[cake] Startup failed Error: private words\n    at start (file:///Applications/Cake.app/out/renderer/assets/index-1a.js:3:14)",
    sourceId: "a",
    lineNumber: 1,
  });
  expect(crashed.mock.calls).toEqual([
    [{ phase: "startup", at: "start out/renderer/assets/index-1a.js:3:14" }],
  ]);
});
