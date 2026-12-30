import type { BrowserWindowConstructorOptions } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { decodeArtifactLineageId } from "../../../../src/contracts/artifacts/artifact-lineage";
import { ArtifactWindows } from "../../../../src/services/electron/ArtifactWindows";

const native = vi.hoisted(() => {
  const state = {
    windows: [] as InstanceType<typeof FakeWindow>[],
    focused: undefined as { focus(): void } | undefined,
  };
  class FakeWindow {
    calls: string[] = [];
    minimized = false;
    destroyed = false;
    private listeners = new Map<string, (() => void)[]>();
    loadFile = vi.fn(async (_path: string, _options: { query: Record<string, string> }) => {});
    loadURL = vi.fn(async (_url: string) => {});
    constructor(readonly options: BrowserWindowConstructorOptions) {
      state.windows.push(this);
    }
    static getFocusedWindow = () => state.focused ?? null;
    on(event: string, listener: () => void) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    }
    isMinimized = () => this.minimized;
    isDestroyed = () => this.destroyed;
    restore() {
      this.minimized = false;
      this.calls.push("restore");
    }
    show = () => this.calls.push("show");
    focus = () => this.calls.push("focus");
    showInactive = () => this.calls.push("showInactive");
    destroy() {
      this.destroyed = true;
      for (const listener of this.listeners.get("closed") ?? []) listener();
    }
  }
  return { state, FakeWindow };
});
vi.mock("electron", () => ({ BrowserWindow: native.FakeWindow }));
vi.mock("../../../../src/services/electron/window-responsiveness-diagnostics", () => ({
  disposeWindowResponsivenessDiagnostics: () => undefined,
}));

beforeEach(() => {
  native.state.windows = [];
  native.state.focused = undefined;
});

const plan = decodeArtifactLineageId("plan");
const sketch = decodeArtifactLineageId("sketch");
function setup(options: { hidden?: boolean; rendererUrl?: string } = {}) {
  const prepareWindow = vi.fn();
  const windows = new ArtifactWindows({
    preloadPath: "/preload.js",
    rendererPath: "/index.html",
    iconPath: "/icon.png",
    hidden: false,
    prepareWindow,
    ...options,
  });
  return { windows, prepareWindow };
}

it("reuses only the same artifact and chat, without taking the keyboard", () => {
  const { windows, prepareWindow } = setup();
  expect(windows.open({ lineageId: plan, sessionId: "chat" }, 7)).toEqual({ alreadyOpen: false });
  const [first] = native.state.windows;
  expect(prepareWindow).toHaveBeenCalledWith(first, 7);
  expect(first!.loadFile).toHaveBeenCalledWith("/index.html", {
    query: { artifactWindow: "plan", openedFrom: "chat" },
  });
  expect(first!.options).toMatchObject({
    show: false,
    acceptFirstMouse: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      focusOnNavigation: false,
    },
  });
  // Movable, resizable and able to go full screen, like any window.
  for (const option of ["movable", "resizable", "fullscreenable", "parent", "type"])
    expect(first!.options).not.toHaveProperty(option);

  expect(windows.open({ lineageId: sketch }, 7)).toEqual({ alreadyOpen: false });
  expect(windows.open({ lineageId: plan, sessionId: "another chat" }, 7)).toEqual({
    alreadyOpen: false,
  });
  expect(windows.open({ lineageId: plan, sessionId: "chat" }, 7)).toEqual({ alreadyOpen: true });
  expect(native.state.windows).toHaveLength(3);
  expect(native.state.windows[2]!.loadFile).toHaveBeenCalledWith("/index.html", {
    query: { artifactWindow: "plan", openedFrom: "another chat" },
  });
  // The window keeps its chat and what the user is doing in it.
  expect(first!.loadFile).toHaveBeenCalledOnce();
  expect(first!.calls).toEqual(["showInactive", "showInactive"]);
});

it("brings a minimized window back and returns the keyboard to the chat's window", () => {
  const { windows } = setup();
  windows.open({ lineageId: plan }, 7);
  const [window] = native.state.windows;
  window!.minimized = true;
  const chat = { focus: vi.fn() };
  native.state.focused = chat;
  windows.open({ lineageId: plan }, 7);
  expect(window!.calls).toEqual(["showInactive", "restore", "showInactive"]);
  expect(chat.focus).toHaveBeenCalledOnce();
});

it("gives a window opened without a chat the chat it is opened from later", () => {
  const { windows } = setup({ rendererUrl: "http://localhost:5173/?theme=x" });
  windows.open({ lineageId: plan }, 7);
  windows.open({ lineageId: plan, sessionId: "chat" }, 7);
  expect(native.state.windows).toHaveLength(1);
  expect(native.state.windows[0]!.loadURL.mock.calls).toEqual([
    ["http://localhost:5173/?theme=x&artifactWindow=plan"],
    ["http://localhost:5173/?theme=x&artifactWindow=plan&openedFrom=chat"],
  ]);
  // A new opening with no chat must never inherit the other window's Send button.
  expect(windows.open({ lineageId: plan }, 7)).toEqual({ alreadyOpen: false });
  expect(native.state.windows).toHaveLength(2);
  expect(native.state.windows[1]!.loadURL.mock.calls).toEqual([
    ["http://localhost:5173/?theme=x&artifactWindow=plan"],
  ]);
});

it("carries how a widget from the Widgets tab reads its saved state", () => {
  const { windows } = setup();
  windows.open({ lineageId: plan, sessionId: "chat", stateSessionId: "other" }, 7);
  windows.open({ lineageId: sketch }, 7);
  windows.open({ lineageId: sketch, attachmentId: "pinned" }, 7);
  windows.open({ lineageId: sketch, attachmentId: "pinned" }, 7);
  windows.open({ lineageId: sketch, sessionId: "chat" }, 7);
  expect(
    native.state.windows.map((window) => window.loadFile.mock.calls.map(([, { query }]) => query)),
  ).toEqual([
    [{ artifactWindow: "plan", openedFrom: "chat", stateFrom: "other" }],
    [
      { artifactWindow: "sketch" },
      { artifactWindow: "sketch", attachment: "pinned" },
      { artifactWindow: "sketch", openedFrom: "chat", attachment: "pinned" },
    ],
  ]);
});

it("opens a new window after the user closed the last one, and none while Cake quits", () => {
  const { windows } = setup();
  windows.open({ lineageId: plan }, 7);
  native.state.windows[0]!.destroy();
  expect(windows.open({ lineageId: plan }, 7)).toEqual({ alreadyOpen: false });
  windows.stop();
  expect(native.state.windows.map((window) => window.destroyed)).toEqual([true, true]);
  expect(() => windows.open({ lineageId: plan }, 7)).toThrow("shutting down");
});

it("shows nothing in a hidden test run", () => {
  const { windows } = setup({ hidden: true });
  windows.open({ lineageId: plan }, 7);
  windows.open({ lineageId: plan }, 7);
  expect(native.state.windows[0]!.calls).toEqual([]);
});
