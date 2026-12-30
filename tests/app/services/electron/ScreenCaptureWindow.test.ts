import { EventEmitter } from "node:events";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureRouting } from "../../../helpers/screen-capture";
import { ScreenCaptureWindow } from "../../../../src/services/electron/ScreenCaptureWindow";
import {
  type CaptureAttachmentRequest,
  captureAccelerator,
  captureOutputSize,
  captureRect,
} from "../../../../src/contracts/desktop/screen-capture-data";

const native = vi.hoisted(() => ({
  windows: [] as unknown[],
  windowOptions: [] as BrowserWindowConstructorOptions[],
  onWindow: undefined as ((window: unknown) => void) | undefined,
  registered: new Map<string, () => void>(),
  permission: "granted",
  blocked: "",
  displays: vi.fn(),
  sources: vi.fn(),
  navigate: vi.fn<() => Promise<void>>(),
  copy: vi
    .fn<(items: { data: Record<string, Blob | string> }[]) => Promise<void>>()
    .mockResolvedValue(undefined),
  output: { width: 2400, height: 1200 },
}));
vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    id = native.windows.length + 10;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      id: this.id * 10,
      setWindowOpenHandler: vi.fn(),
    });
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    hide = vi.fn();
    constructor(options: BrowserWindowConstructorOptions) {
      super();
      native.windowOptions.push(options);
      native.windows.push(this);
      const created = native.onWindow;
      native.onWindow = undefined;
      created?.(this);
    }
    loadFile = native.navigate;
    loadURL = native.navigate;
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  },
  clipboard: { write: native.copy },
  ClipboardItem: class {
    constructor(readonly data: Record<string, Blob | string>) {}
  },
  desktopCapturer: { getSources: native.sources },
  screen: {
    getAllDisplays: native.displays,
    getCursorScreenPoint: () => ({ x: -100, y: 10 }),
    getDisplayNearestPoint: () => ({
      id: 2,
      bounds: { x: -1200, y: 0, width: 1200, height: 600 },
      workArea: { x: -1200, y: 25, width: 1200, height: 535 },
      size: { width: 1200, height: 600 },
      scaleFactor: 2,
    }),
  },
  systemPreferences: { getMediaAccessStatus: () => native.permission },
  dialog: { showErrorBox: vi.fn() },
  globalShortcut: {
    register: (key: string, action: () => void) => {
      if (key === native.blocked || native.registered.has(key)) return false;
      native.registered.set(key, action);
      return true;
    },
    unregister: (key: string) => {
      native.registered.delete(key);
    },
  },
  nativeImage: {
    createFromDataURL: () => ({
      isEmpty: () => false,
      getSize: () => native.output,
      resize: (size: { width: number; height: number }) => {
        native.output = size;
        return { toPNG: () => Buffer.from("resized") };
      },
      toPNG: () => Buffer.from("original"),
    }),
  },
}));

import { BrowserWindow as NativeWindow, dialog } from "electron";

beforeEach(() => {
  native.windows.splice(0);
  native.windowOptions.splice(0);
  native.onWindow = undefined;
  native.registered.clear();
  native.blocked = "";
  native.permission = "granted";
  native.output = { width: 2400, height: 1200 };
  native.copy.mockReset().mockResolvedValue(undefined);
  vi.mocked(dialog.showErrorBox).mockClear();
  native.navigate.mockReset().mockResolvedValue(undefined);
  native.displays.mockReset().mockReturnValue([]);
  native.sources.mockReset();
  native.sources.mockResolvedValue([
    {
      display_id: "2",
      thumbnail: {
        isEmpty: () => false,
        getSize: () => ({ width: 2400, height: 1200 }),
        toDataURL: () => "data:image/png;base64,still",
      },
    },
  ]);
});
const settings = {
  shortcut: "Mod+Shift+6",
  talkAndDrawShortcut: "Mod+Shift+9",
  autoPlaceTalkAndDraw: true,
  maxDimension: 1024,
};

function fixture(hidden = true, rendererUrl?: string) {
  const owner = new NativeWindow({ show: false });
  let foreground = owner;
  const setForeground = (window: BrowserWindow) => {
    foreground = window;
  };
  const requestCapture = vi.fn();
  const requestAttachment = vi.fn(
    (_owner: BrowserWindow, _request: CaptureAttachmentRequest) => true,
  );
  const capture = new ScreenCaptureWindow({
    preloadPath: "/preload",
    rendererPath: "/renderer",
    hidden,
    rendererUrl,
    targetWindow: () => foreground,
    requestCapture,
    requestAttachment,
  });
  capture.configure(owner, settings);
  return { owner, capture, requestCapture, requestAttachment, setForeground };
}
function startOverlay(
  capture: ScreenCaptureWindow,
  owner: BrowserWindow,
  signal = new AbortController().signal,
  routing = captureRouting,
) {
  const created = new Promise<BrowserWindow>((resolve) => {
    native.onWindow = (window) => {
      if (!(window instanceof NativeWindow)) throw new Error("Missing overlay");
      resolve(window);
    };
  });
  const running = capture.start(owner, routing, signal);
  return { created, running };
}

describe("Screenshot editor startup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function latestWindow() {
    const window = native.windows.at(-1);
    if (!(window instanceof NativeWindow)) throw new Error("Missing overlay");
    return window;
  }

  it("reuses the still after ERR_FAILED and keeps private paths and pixels out of diagnostics", async () => {
    const { owner, capture } = fixture(false);
    native.navigate.mockRejectedValueOnce(
      Object.assign(new Error("ERR_FAILED (-2) loading /private/index.html"), { errno: -2 }),
    );
    const { created, running } = startOverlay(capture, owner);
    const first = await created;
    const snapshot = capture.state(first.webContents.id);
    await vi.advanceTimersByTimeAsync(0);
    const second = latestWindow();
    expect(first.isDestroyed()).toBe(true);
    expect(first.show).not.toHaveBeenCalled();
    expect(second.show).toHaveBeenCalledOnce();
    expect(native.sources).toHaveBeenCalledOnce();
    expect(capture.state(second.webContents.id)).toBe(snapshot);
    expect(() => capture.state(first.webContents.id)).toThrow("does not own");
    expect(console.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        attempt: 1,
        reason: "navigation (-2)",
        acquisitionMs: expect.any(Number),
        navigationMs: expect.any(Number),
      }),
    );
    const logs = JSON.stringify([
      vi.mocked(console.warn).mock.calls,
      vi.mocked(console.info).mock.calls,
    ]);
    expect(logs).not.toContain("/private");
    expect(logs).not.toContain(snapshot.image);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(second.isDestroyed()).toBe(false);
    second.destroy();
    await running;
  });

  it("bounds two stalled loads and isolates late navigation and events from the next capture", async () => {
    const { owner, capture } = fixture(false);
    const late = Promise.withResolvers<void>();
    const rejected = Promise.withResolvers<void>();
    native.navigate.mockReturnValueOnce(late.promise).mockReturnValueOnce(rejected.promise);
    const { created, running } = startOverlay(capture, owner);
    const first = await created;
    const failure = expect(running).rejects.toThrow("restart Cake");
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
    const second = latestWindow();
    expect(native.navigate).toHaveBeenCalledTimes(2);
    expect(first.isDestroyed()).toBe(true);
    expect(second.isDestroyed()).toBe(true);
    expect(owner.listenerCount("closed")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const next = startOverlay(capture, owner);
    const active = await next.created;
    late.resolve();
    rejected.reject(new Error("late rejection"));
    first.emit("closed");
    second.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(first.show).not.toHaveBeenCalled();
    expect(second.show).not.toHaveBeenCalled();
    expect(active.show).toHaveBeenCalledOnce();
    expect(capture.state(active.webContents.id).image).toContain("still");
    active.destroy();
    await next.running;
  });

  it.each(["abort", "owner", "owner renderer", "overlay", "stop"])(
    "cancels a stalled load on %s without retry",
    async (cause) => {
      const { owner, capture } = fixture(false);
      const controller = new AbortController();
      const late = Promise.withResolvers<void>();
      native.navigate.mockReturnValueOnce(late.promise);
      const { created, running } = startOverlay(capture, owner, controller.signal);
      const overlay = await created;
      if (cause === "abort") controller.abort();
      if (cause === "owner") owner.destroy();
      if (cause === "owner renderer")
        owner.webContents.emit("render-process-gone", {}, { reason: "crashed" });
      if (cause === "overlay") overlay.destroy();
      if (cause === "stop") capture.stop();
      expect(await running).toEqual({ annotationColor: "yellow" });
      expect(overlay.isDestroyed()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      late.resolve();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(overlay.show).not.toHaveBeenCalled();
      expect(native.navigate).toHaveBeenCalledOnce();
    },
  );

  it("recovers startup renderer loss but never replaces an active editor after a crash", async () => {
    const { owner, capture } = fixture(false);
    native.navigate.mockReturnValueOnce(new Promise(() => {}));
    const { created, running } = startOverlay(capture, owner);
    const first = await created;
    first.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(first.isDestroyed()).toBe(true);
    const second = latestWindow();
    expect(second.show).toHaveBeenCalledOnce();
    second.webContents.emit("render-process-gone", {}, { reason: "oom" });
    await expect(running).rejects.toThrow("closed unexpectedly");
    expect(second.isDestroyed()).toBe(true);
    expect(native.navigate).toHaveBeenCalledTimes(2);
  });

  it("reports exhausted URL navigation without leaking the URL", async () => {
    const url = "http://localhost:3000/?token=private";
    const { owner, capture } = fixture(false, url);
    native.navigate.mockRejectedValue(new Error(url));
    const { running } = startOverlay(capture, owner);
    await expect(running).rejects.toThrow(
      /^The screenshot editor couldn't open after two attempts\. Try capturing again\. If it keeps failing, restart Cake\.$/,
    );
    expect(native.navigate).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("private");
    expect(latestWindow().isDestroyed()).toBe(true);
  });
});

describe("Talk & Draw shortcut", () => {
  it("keeps the custom screenshot key separate and disarms both while rebinding", () => {
    const { owner, capture, requestCapture } = fixture(false);
    native.registered.get("CommandOrControl+Shift+6")!();
    native.registered.get("CommandOrControl+Shift+9")!();
    expect(requestCapture.mock.calls).toEqual([[owner], [owner, true]]);
    capture.configure(owner, { ...settings, shortcut: "", talkAndDrawShortcut: "" });
    expect(native.registered.size).toBe(0);
    capture.configure(owner, {
      ...settings,
      shortcut: "Mod+Shift+8",
      talkAndDrawShortcut: "Alt+F4",
    });
    native.registered.get("CommandOrControl+Shift+8")!();
    expect(requestCapture).toHaveBeenLastCalledWith(owner);
    native.registered.get("Alt+F4")!();
    expect(requestCapture).toHaveBeenLastCalledWith(owner, true);
    capture.stop();
    expect(native.registered.size).toBe(0);
  });

  it("still registers Talk & Draw when the OS refuses the ordinary shortcut", () => {
    const { capture, owner, requestCapture } = fixture(false);
    capture.configure(owner, { ...settings, shortcut: "", talkAndDrawShortcut: "" });
    native.blocked = "CommandOrControl+Shift+6";
    expect(() => capture.configure(owner, settings)).toThrow("screen capture global shortcut");
    native.registered.get("CommandOrControl+Shift+9")!();
    expect(requestCapture).toHaveBeenCalledWith(owner, true);
    capture.stop();
  });

  it("never arms the recording key in a hidden instance", () => {
    const { capture } = fixture();
    expect([...native.registered.keys()]).toEqual(["CommandOrControl+Shift+6"]);
    capture.stop();
  });

  it("never records over a saved screenshot key and keeps screenshots usable on OS refusal", () => {
    const { capture, owner, requestCapture } = fixture(false);
    const nine = "CommandOrControl+Shift+9";
    expect(() => capture.configure(owner, { ...settings, shortcut: "Mod+Shift+9" })).toThrow(
      "different",
    );
    native.registered.get(nine)!();
    expect(requestCapture).toHaveBeenLastCalledWith(owner);
    native.blocked = nine;
    expect(() => capture.configure(owner, settings)).toThrow("Talk & Draw");
    native.registered.get("CommandOrControl+Shift+6")!();
    expect(requestCapture.mock.calls).toEqual([[owner], [owner]]);
    capture.stop();
  });

  const monitor = {
    id: 3,
    label: "Studio Display",
    internal: false,
    bounds: { x: 0, y: -120, width: 1920, height: 1080 },
  };
  const ipad = {
    id: 4,
    label: "Alex’s iPad",
    internal: false,
    bounds: { x: 1920, y: 50, width: 1024, height: 768 },
  };
  const source = { x: -1200, y: 0, width: 1200, height: 600 };
  it.each([
    {
      name: "prefers Sidecar",
      talk: true,
      auto: true,
      displays: [monitor, ipad],
      expected: ipad.bounds,
    },
    {
      name: "uses a regular external monitor",
      talk: true,
      auto: true,
      displays: [monitor],
      expected: monitor.bounds,
    },
    { name: "has no second display", talk: true, auto: true, displays: [], expected: source },
    {
      name: "ignores mirrors and the built-in display",
      talk: true,
      auto: true,
      displays: [
        { ...monitor, internal: true },
        { ...ipad, bounds: source },
      ],
      expected: source,
    },
    { name: "honors placement off", talk: true, auto: false, displays: [ipad], expected: source },
    {
      name: "leaves normal capture in place",
      talk: false,
      auto: true,
      displays: [ipad],
      expected: source,
    },
  ])("$name without changing the captured pixels", async ({ talk, auto, displays, expected }) => {
    const { owner, capture } = fixture(false);
    capture.configure(owner, { ...settings, autoPlaceTalkAndDraw: auto });
    native.displays.mockReturnValue(displays);
    const { created, running } = startOverlay(
      capture,
      owner,
      undefined,
      talk ? { ...captureRouting, talkAndDraw: true } : captureRouting,
    );
    const window = await created;
    expect(native.sources).toHaveBeenCalledWith(
      expect.objectContaining({ thumbnailSize: { width: 2400, height: 1200 } }),
    );
    expect(native.windowOptions.at(-1)).toMatchObject(expected);
    expect(capture.state(window.webContents.id)).toMatchObject({
      image: "data:image/png;base64,still",
      width: 2400,
      height: 1200,
      automaticTopInset: process.platform === "darwin" ? 50 : 0,
    });
    window.destroy();
    await running;
    capture.stop();
  });
});

describe("Native screen capture lifetime", () => {
  it("keeps fullscreen workspace behavior window-local across repeated captures", async () => {
    const { owner, capture } = fixture();
    try {
      for (const outcome of ["finish", "abort", "close"] as const) {
        const controller = new AbortController();
        const { running, created } = startOverlay(capture, owner, controller.signal);
        const window = await created;
        const options = native.windowOptions.at(-1)!;
        expect(options).toMatchObject({ show: false, alwaysOnTop: true, frame: false });
        if (process.platform === "darwin") {
          expect(options.type).toBe("panel");
          // This API would transform the entire app into a UIElementApplication on macOS.
          // Panels already join all Spaces and float above fullscreen windows themselves.
          expect(window.setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
        } else {
          expect(options.type).toBeUndefined();
          expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
            visibleOnFullScreen: true,
          });
        }
        if (outcome === "finish")
          await capture.finish(window.webContents.id, undefined, { annotationColor: "yellow" });
        else if (outcome === "abort") controller.abort();
        else window.destroy();
        expect(await running).toEqual({ annotationColor: "yellow" });
        expect(window.isDestroyed()).toBe(true);
      }
    } finally {
      capture.stop();
    }
  });
  it("selects the pointer's Retina display and waits for the owning composer to accept", async () => {
    const { owner, capture, requestAttachment } = fixture();
    const { running, created } = startOverlay(capture, owner);
    const window = await created;
    // Toolbar clearance must not shift/shrink the native overlay or change capture coordinates.
    expect(native.windowOptions.at(-1)).toMatchObject({
      x: -1200,
      y: 0,
      width: 1200,
      height: 600,
    });
    expect(native.sources).toHaveBeenCalledWith({
      types: ["screen"],
      thumbnailSize: { width: 2400, height: 1200 },
      fetchWindowIcons: false,
    });
    expect(() => capture.state(owner.webContents.id)).toThrow("does not own");
    expect(capture.state(window.webContents.id)).toMatchObject({
      width: 2400,
      height: 1200,
      maxDimension: 1024,
      automaticTopInset: process.platform === "darwin" ? 50 : 0,
    });
    const submission = {
      destination: { kind: "cake-chat" as const, sessionId: "chat" },
      image: "data:image/png;base64,composed",
      annotationText: "1. First\n   second",
    };
    const finishing = capture.finish(window.webContents.id, submission, {
      annotationColor: "cyan",
    });
    const [recipient, request] = requestAttachment.mock.lastCall!;
    expect(recipient).toBe(owner);
    expect(request.result).toEqual({
      destination: submission.destination,
      data: Buffer.from("resized").toString("base64"),
      annotationText: submission.annotationText,
    });
    expect(() => capture.respondToAttachment(window.webContents.id, request.requestId)).toThrow(
      "does not own",
    );
    expect(window.isDestroyed()).toBe(false);
    capture.respondToAttachment(owner.webContents.id, request.requestId, "Draft is full");
    await expect(finishing).rejects.toThrow("Draft is full");
    expect(window.isDestroyed()).toBe(false);
    const retry = capture.finish(window.webContents.id, submission, { annotationColor: "cyan" });
    capture.respondToAttachment(
      owner.webContents.id,
      requestAttachment.mock.lastCall![1].requestId,
    );
    await retry;
    expect(await running).toEqual({ annotationColor: "cyan" });
    expect(native.output).toMatchObject({ width: 1024, height: 512 });
    expect(window.isDestroyed()).toBe(true);
    capture.stop();
  });
  it("continues a batch from its owner even when another window becomes the shortcut target", async () => {
    const { owner, capture, requestAttachment, requestCapture, setForeground } = fixture();
    const { running, created } = startOverlay(capture, owner);
    const window = await created;
    const attaching = capture.finish(
      window.webContents.id,
      {
        destination: { kind: "cake-chat", sessionId: "chat" },
        image: "data:image/png;base64,composed",
        annotationText: "",
        next: "notes",
        closeUps: [{ marks: [1, 2], image: "data:image/png;base64,sheet" }],
      },
      { annotationColor: "yellow" },
    );
    capture.respondToAttachment(
      owner.webContents.id,
      requestAttachment.mock.lastCall![1].requestId,
    );
    await attaching;
    await running;
    expect(requestAttachment.mock.lastCall![1].result).toMatchObject({
      next: "notes",
      closeUps: [{ marks: [1, 2], data: Buffer.from("original").toString("base64") }],
    });
    const other = new NativeWindow({ show: false });
    setForeground(other);
    const shortcut = native.registered.get(captureAccelerator("Mod+Shift+6"))!;
    shortcut();
    expect(requestCapture).toHaveBeenLastCalledWith(owner);
    await expect(
      capture.start(other, captureRouting, new AbortController().signal),
    ).rejects.toThrow("where it started");
    capture.release(owner);
    shortcut();
    expect(requestCapture).toHaveBeenLastCalledWith(other);
    capture.stop();
  });

  it("copies image and numbered text in one native write without closing or delivering", async () => {
    const { owner, capture } = fixture();
    const { running, created } = startOverlay(capture, owner);
    const window = await created;
    await capture.copy(window.webContents.id, {
      image: "data:image/png;base64,copy",
      annotationText: "1. Arrow\n   continued\n2. Stroke",
    });
    expect(native.copy).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        data: {
          "image/png": expect.any(Blob),
          "text/plain": "1. Arrow\n   continued\n2. Stroke",
        },
      }),
    ]);
    const png = native.copy.mock.calls[0]![0][0]!.data["image/png"];
    if (!(png instanceof Blob)) throw new Error("Missing PNG payload");
    expect(png.type).toBe("image/png");
    expect(await png.text()).toBe("resized");
    expect(window.isDestroyed()).toBe(false);
    expect(() => capture.state(window.webContents.id)).not.toThrow();
    await capture.finish(window.webContents.id, undefined, { annotationColor: "yellow" });
    expect(await running).toEqual({ annotationColor: "yellow" });
    capture.stop();
  });
  it("rejects concurrent activation, tears down on cancellation, and permits another capture", async () => {
    const { owner, capture } = fixture();
    const controller = new AbortController();
    const { running, created } = startOverlay(capture, owner, controller.signal);
    const window = await created;
    await expect(
      capture.start(owner, captureRouting, new AbortController().signal),
    ).rejects.toThrow("already open");
    controller.abort();
    expect(await running).toEqual({ annotationColor: "yellow" });
    expect(window.isDestroyed()).toBe(true);
    const retry = startOverlay(capture, owner);
    const next = await retry.created;
    await capture.finish(next.webContents.id, undefined, { annotationColor: "yellow" });
    expect(await retry.running).toEqual({ annotationColor: "yellow" });
    capture.stop();
  });
  it("creates no overlay when cancelled during screen acquisition", async () => {
    let resolve!: (sources: unknown[]) => void;
    native.sources.mockImplementation(
      () =>
        new Promise((complete) => {
          resolve = complete;
        }),
    );
    const { owner, capture } = fixture();
    const controller = new AbortController();
    const running = capture.start(owner, captureRouting, controller.signal);
    controller.abort();
    expect(await running).toEqual({ annotationColor: "yellow" });
    resolve([]);
    expect(native.windows).toHaveLength(1);
    capture.stop();
  });
  it("closes the overlay when its origin closes and removes origin listeners on teardown", async () => {
    const { owner, capture } = fixture();
    const { running, created } = startOverlay(capture, owner);
    const overlay = await created;
    expect(owner.listenerCount("closed")).toBe(1);
    owner.destroy();
    expect(await running).toEqual({ annotationColor: "yellow" });
    expect(overlay.isDestroyed()).toBe(true);
    expect(owner.listenerCount("closed")).toBe(0);
    expect(() => capture.state(overlay.webContents.id)).toThrow("does not own");
    capture.stop();
  });
  it("creates no overlay when its origin closes during screen acquisition", async () => {
    let resolve!: (sources: unknown[]) => void;
    native.sources.mockImplementation(
      () =>
        new Promise((complete) => {
          resolve = complete;
        }),
    );
    const { owner, capture } = fixture();
    const running = capture.start(owner, captureRouting, new AbortController().signal);
    owner.destroy();
    resolve([]);
    expect(await running).toEqual({ annotationColor: "yellow" });
    expect(native.windows).toHaveLength(1);
    capture.stop();
  });
  it("cancels when the overlay closes and unregisters only its own shortcut on shutdown", async () => {
    const { owner, capture, requestCapture } = fixture();
    native.registered.get("CommandOrControl+Shift+6")?.();
    expect(requestCapture).toHaveBeenCalledWith(owner);
    const { running, created } = startOverlay(capture, owner);
    (await created).destroy();
    expect(await running).toEqual({ annotationColor: "yellow" });
    native.registered.set("OtherShortcut", () => {});
    capture.stop();
    expect([...native.registered.keys()]).toEqual(["OtherShortcut"]);
  });
  it("requests a capture from the target window without showing the no-window alert", () => {
    const { owner, requestCapture } = fixture();
    native.registered.get("CommandOrControl+Shift+6")?.();
    expect(requestCapture).toHaveBeenCalledWith(owner);
    expect(dialog.showErrorBox).not.toHaveBeenCalled();
  });
  it("alerts only a visible instance that has no window to capture into", () => {
    for (const hidden of [false, true]) {
      const owner = new NativeWindow({ show: false });
      const capture = new ScreenCaptureWindow({
        preloadPath: "/preload",
        rendererPath: "/renderer",
        hidden,
        targetWindow: () => undefined,
        requestAttachment: () => false,
        requestCapture: vi.fn(),
      });
      capture.activate(owner);
      native.registered.get("CommandOrControl+Shift+8")?.();
      capture.stop();
    }
    expect(dialog.showErrorBox).toHaveBeenCalledTimes(1);
  });
  it("does not open a late overlay after shutdown during screen acquisition", async () => {
    let resolve!: (sources: unknown[]) => void;
    native.sources.mockImplementation(
      () =>
        new Promise((complete) => {
          resolve = complete;
        }),
    );
    const { owner, capture } = fixture();
    const running = capture.start(owner, captureRouting, new AbortController().signal);
    capture.stop();
    resolve([]);
    expect(await running).toEqual({ annotationColor: "yellow" });
    expect(native.windows).toHaveLength(1);
  });
  it("keeps the working shortcut when a replacement is unavailable", () => {
    const { owner, capture } = fixture();
    native.blocked = "CommandOrControl+Shift+7";
    expect(() => capture.configure(owner, { ...settings, shortcut: "Mod+Shift+7" })).toThrow(
      "unavailable",
    );
    expect(native.registered.has("CommandOrControl+Shift+6")).toBe(true);
    capture.configure(owner, { ...settings, shortcut: "" });
    expect(native.registered.size).toBe(0);
    capture.stop();
  });
});

describe("Capture geometry", () => {
  it("normalizes reverse-direction crops", () =>
    expect(captureRect({ x: 80, y: 90 }, { x: 10, y: 20 })).toEqual({
      x: 10,
      y: 20,
      width: 70,
      height: 70,
    }));
  it("caps the longest edge without enlarging small captures", () => {
    expect(captureOutputSize(4000, 2000, 1024)).toEqual({ width: 1024, height: 512 });
    expect(captureOutputSize(300, 600, 1024)).toEqual({ width: 300, height: 600 });
  });
  it("converts recorded shortcuts into native accelerators", () => {
    expect(captureAccelerator("Mod+Shift+6")).toBe("CommandOrControl+Shift+6");
    expect(captureAccelerator("Ctrl+Alt+ArrowUp")).toBe("Control+Alt+Up");
    expect(captureAccelerator("")).toBe("");
  });
});
