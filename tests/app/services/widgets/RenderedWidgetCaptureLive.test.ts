import { createRequire } from "node:module";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { beforeEach, describe, expect, vi } from "vitest";
import { RenderedWidgetCapture } from "../../../../src/services/widgets/RenderedWidgetCapture";
import { RenderedWidgetCaptureLive } from "../../../../src/services/widgets/RenderedWidgetCaptureLive";

// SAFETY: jsdom's documented public constructor; the package has no installed declarations.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "outside-only" },
  ) => {
    window: Window & { eval(script: string): unknown; MessageEvent: typeof MessageEvent };
  };
};

const native = vi.hoisted(() => ({
  create: vi.fn(),
  setTitle: vi.fn(),
  destroy: vi.fn(),
  loadURL: vi.fn<() => Promise<void>>(),
  setWindowOpenHandler: vi.fn(),
  executeJavaScript: vi.fn<(script: string, userGesture: boolean) => Promise<unknown>>(),
  capturePage: vi.fn<() => Promise<{ toPNG: () => Buffer }>>(),
}));

vi.mock("electron", () => ({
  BrowserWindow: class {
    constructor(options: unknown) {
      native.create(options);
    }
    setTitle = native.setTitle;
    destroy = native.destroy;
    loadURL = native.loadURL;
    webContents = {
      setWindowOpenHandler: native.setWindowOpenHandler,
      executeJavaScript: native.executeJavaScript,
      capturePage: native.capturePage,
    };
  },
}));

const widget = {
  token: "00000000-0000-4000-8000-000000000001",
  url: "cake-widget://document/00000000-0000-4000-8000-000000000001",
};

beforeEach(() => {
  vi.resetAllMocks();
  native.loadURL.mockResolvedValue(undefined);
  native.executeJavaScript.mockResolvedValue({
    rect: { x: 0, y: 0, width: 560, height: 480 },
    diagnostics: ["viewport=560x480"],
  });
  native.capturePage.mockResolvedValue({ toPNG: () => Buffer.from("png") });
});

describe("RenderedWidgetCaptureLive", () => {
  it.effect("uses the capture contract with a sandboxed window and releases it", () =>
    Effect.gen(function* () {
      const capture = yield* RenderedWidgetCapture;
      const result = yield* capture.capture("session", widget, new AbortController().signal, {
        count: 1,
      });
      expect(result).toEqual({ pngBase64: "cG5n", diagnostics: ["viewport=560x480"] });
      expect(native.create).toHaveBeenCalledWith(
        expect.objectContaining({
          width: 560,
          height: 480,
          show: false,
          webPreferences: expect.objectContaining({
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            offscreen: { deviceScaleFactor: 2 },
          }),
        }),
      );
      const script = native.executeJavaScript.mock.calls[0]?.[0];
      expect(script).toContain('frame.sandbox = "allow-scripts"');
      expect(script).toContain('frame.referrerPolicy = "no-referrer"');
      expect(script).toContain("event.source !== frame.contentWindow");
      expect(script).toContain("value.token !== token");
      expect(script).toContain(widget.url);
      expect(script).toContain('let artifactState = { version: 1, value: {"count":1} }');
      expect(script).toContain('value.type === "artifact-state-read"');
      expect(script).toContain('source: "cake-artifact-host"');
      expect(script).toContain("request.expectedVersion !== artifactState.version");
      expect(native.destroy).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect("draws a view of the size that was asked for", () =>
    Effect.gen(function* () {
      const viewport = { width: 1180, height: 820 };
      native.executeJavaScript.mockResolvedValue({
        rect: { x: 0, y: 0, ...viewport },
        diagnostics: [],
      });
      const capture = yield* RenderedWidgetCapture;
      yield* capture.capture("session", widget, new AbortController().signal, null, viewport);
      expect(native.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ...viewport,
          show: false,
          webPreferences: expect.objectContaining({
            sandbox: true,
            offscreen: { deviceScaleFactor: 1 },
          }),
        }),
      );
      expect(native.executeJavaScript.mock.calls[0]?.[0]).toContain(
        "let artifactState = { version: 1, value: null }",
      );
    }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect.each(["light", "dark"] as const)(
    "opens the widget in the %s theme, like a published one",
    (colorScheme) =>
      Effect.gen(function* () {
        const theme = { colorScheme, tokens: { background: "oklch(20% 0 0)", "font-sans": '"A"' } };
        const capture = yield* RenderedWidgetCapture;
        const { signal } = new AbortController();
        yield* capture.capture("session", widget, signal, undefined, undefined, theme);
        const { window } = new JSDOM("<body></body>", { runScripts: "outside-only" });
        window.eval(native.executeJavaScript.mock.calls[0]![0]);
        const url = new URL(window.document.querySelector("iframe")!.src);
        // The widget document reads its theme from here before its first paint.
        const initial = new URLSearchParams(url.hash.slice(1)).get("cake-widget");
        expect(JSON.parse(initial!)).toEqual({ theme });
        expect(url.href.split("#")[0]).toBe(widget.url);
        window.close();
      }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect("answers a widget that saves only its changes while it is drawn", () =>
    Effect.gen(function* () {
      const capture = yield* RenderedWidgetCapture;
      yield* capture.capture("session", widget, new AbortController().signal);
      const { window } = new JSDOM("<body></body>", { runScripts: "outside-only" });
      window.eval(native.executeJavaScript.mock.calls[0]![0]);
      const frame = window.document.querySelector("iframe")!;
      const answer = vi.spyOn(frame.contentWindow!, "postMessage").mockReturnValue();
      const update = (value: object) => {
        window.dispatchEvent(
          new window.MessageEvent("message", {
            source: frame.contentWindow,
            data: {
              source: "cake-inline-widget",
              token: widget.token,
              type: "artifact-state-update",
              value: { id: "save", expectedVersion: 0, ...value },
            },
          }),
        );
        return (answer.mock.lastCall![0] as { value: object }).value;
      };
      const initial = { list: [] };
      expect(
        update({ initial, edits: [{ op: "set", path: "/list/-", value: "first" }] }),
      ).toMatchObject({ ok: true, state: { version: 1, value: { list: ["first"] } } });
      expect(update({ initial, edits: [{ op: "set", path: "/a~1b", value: 1 }] })).toMatchObject({
        ok: true,
        state: { version: 2, value: { list: ["first"], "a/b": 1 } },
      });
      for (const edits of [[], [{ op: "remove", path: "/list/4" }]])
        expect(update({ edits })).toMatchObject({ ok: false, error: expect.any(String) });
      window.close();
    }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect("does not create a native window for an already cancelled capture", () =>
    Effect.gen(function* () {
      const controller = new AbortController();
      controller.abort();
      const capture = yield* RenderedWidgetCapture;
      const error = yield* Effect.flip(capture.capture("session", widget, controller.signal));
      expect(error.kind).toBe("cancelled");
      expect(native.create).not.toHaveBeenCalled();
    }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect(
    "keeps the window and serialization permit until cancelled native capture settles",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const pixels = yield* Deferred.make<{ toPNG: () => Buffer }>();
        const toPNG = vi.fn(() => Buffer.from("cancelled pixels"));
        let capturing = false;
        native.create.mockImplementation(() => expect(capturing).toBe(false));
        native.destroy.mockImplementation(() => expect(capturing).toBe(false));
        native.capturePage.mockImplementationOnce(() => {
          capturing = true;
          Deferred.doneUnsafe(entered, Effect.void);
          return Effect.runPromise(Deferred.await(pixels));
        });
        const finishPixels = () => {
          capturing = false;
          Deferred.doneUnsafe(pixels, Effect.succeed({ toPNG }));
        };
        const capture = yield* RenderedWidgetCapture;
        const controller = new AbortController();
        const first = yield* capture
          .capture("first", widget, controller.signal)
          .pipe(Effect.flip, Effect.forkChild);
        yield* Effect.gen(function* () {
          yield* Deferred.await(entered);
          controller.abort();
          const second = yield* capture
            .capture("second", widget, new AbortController().signal)
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.yieldNow;
          expect(native.create).toHaveBeenCalledOnce();
          expect(native.destroy).not.toHaveBeenCalled();
          finishPixels();
          expect((yield* Fiber.join(first)).kind).toBe("cancelled");
          expect(yield* Fiber.join(second)).toEqual({
            pngBase64: "cG5n",
            diagnostics: ["viewport=560x480"],
          });
          expect(toPNG).not.toHaveBeenCalled();
          expect(native.create).toHaveBeenCalledTimes(2);
          expect(native.destroy).toHaveBeenCalledTimes(2);
        }).pipe(Effect.ensuring(Effect.sync(finishPixels)));
      }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect(
    "cancels a queued capture without acquiring a window or disturbing the active capture",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const pixels = yield* Deferred.make<{ toPNG: () => Buffer }>();
        native.capturePage.mockImplementationOnce(() => {
          Deferred.doneUnsafe(entered, Effect.void);
          return Effect.runPromise(Deferred.await(pixels));
        });
        const capture = yield* RenderedWidgetCapture;
        const first = yield* capture
          .capture("active", widget, new AbortController().signal)
          .pipe(Effect.forkChild);
        const finishPixels = () =>
          Deferred.doneUnsafe(pixels, Effect.succeed({ toPNG: () => Buffer.from("png") }));
        yield* Effect.gen(function* () {
          yield* Deferred.await(entered);
          const controller = new AbortController();
          const queued = yield* capture
            .capture("queued", widget, controller.signal)
            .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
          controller.abort();
          expect((yield* Fiber.join(queued)).kind).toBe("cancelled");
          expect(native.create).toHaveBeenCalledOnce();
          expect(native.destroy).not.toHaveBeenCalled();
          finishPixels();
          expect((yield* Fiber.join(first)).pngBase64).toBe("cG5n");
          expect(native.capturePage).toHaveBeenCalledOnce();
          expect(native.destroy).toHaveBeenCalledOnce();
        }).pipe(Effect.ensuring(Effect.sync(finishPixels)));
      }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect.each([
    [{ diagnostics: [], runtimeError: "render failed" }, "widget"],
    [{ diagnostics: [], runtimeError: "Widget did not become ready" }, "infrastructure"],
    [{ diagnostics: [] }, "infrastructure"],
    [{ rect: { x: 0, y: 0, width: 1, height: 480 }, diagnostics: [] }, "infrastructure"],
    [{ rect: "untrusted", diagnostics: [] }, "infrastructure"],
  ] as const)(
    "preserves prepared-result validation and error classification %#",
    ([prepared, kind]) =>
      Effect.gen(function* () {
        native.executeJavaScript.mockResolvedValue(prepared);
        const capture = yield* RenderedWidgetCapture;
        const error = yield* Effect.flip(
          capture.capture("session", widget, new AbortController().signal),
        );
        expect(error.kind).toBe(kind);
        expect(native.capturePage).not.toHaveBeenCalled();
        expect(native.destroy).toHaveBeenCalledOnce();
      }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );

  it.effect("rejects empty pixels and releases the native window", () =>
    Effect.gen(function* () {
      native.capturePage.mockResolvedValue({ toPNG: () => Buffer.alloc(0) });
      const capture = yield* RenderedWidgetCapture;
      const error = yield* Effect.flip(
        capture.capture("session", widget, new AbortController().signal),
      );
      expect(error.kind).toBe("infrastructure");
      expect(error.message).toBe("Widget preview capture is empty or too large");
      expect(native.destroy).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(RenderedWidgetCaptureLive)),
  );
});
