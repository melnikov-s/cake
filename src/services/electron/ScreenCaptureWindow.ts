import { randomUUID } from "node:crypto";
import {
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  globalShortcut,
  nativeImage,
  screen,
  systemPreferences,
} from "electron";
import {
  captureAccelerator,
  captureOutputSize,
  startsCaptureRecording,
  DEFAULT_CAPTURE_MAX_DIMENSION,
  DEFAULT_CAPTURE_SHORTCUT,
  type CapturePreferences,
  type CaptureAttachmentRequest,
  type CaptureSubmission,
  type CaptureCompletion,
  type ScreenCaptureSettings,
  type ScreenCaptureSnapshot,
} from "../../contracts/desktop/screen-capture-data";

import { markCakeWindow } from "./cake-windows";
import { automaticCaptureTopInset, talkAndDrawDisplay } from "./screen-capture-geometry";

// Bound each navigation, not the time spent annotating a screenshot.
const EDITOR_LOAD_MS = 5_000;

function loadFailure(error: unknown) {
  // Electron messages include the full file path or development URL.
  const errno = error instanceof Error && "errno" in error ? error.errno : undefined;
  if (Number.isInteger(errno)) return `navigation (${errno})`;
  if (error instanceof Error && error.message.startsWith("ERR_FAILED (-2)"))
    return "navigation (-2)";
  return "navigation";
}

interface CaptureWindowOptions {
  readonly preloadPath: string;
  readonly rendererPath: string;
  readonly rendererUrl?: string;
  /** Background test instances: never show native UI, including the overlay and alerts. */
  readonly hidden: boolean;
  readonly targetWindow: () => BrowserWindow | undefined;
  readonly requestCapture: (window: BrowserWindow, talkAndDraw?: true) => void;
  /** The Cake Chat menu owns its shortcut even when not registered globally. */
  readonly reservedShortcut?: () => string;
  readonly requestAttachment: (owner: BrowserWindow, request: CaptureAttachmentRequest) => boolean;
}

/** Native boundary: one capture at a time, with its window and pixels owned until completion.
 * No files are created; Copy explicitly writes both native clipboard formats.
 * The caller's aborted RPC tears down the overlay.
 */
export class ScreenCaptureWindow {
  private readonly settings = new Map<number, ScreenCaptureSettings>();
  private accelerator = "";
  private talkAndDrawAccelerator = "";
  private capturing = false;
  private stopped = false;
  private overlay: BrowserWindow | undefined;
  private snapshot: ScreenCaptureSnapshot | undefined;
  private complete: ((completion?: CaptureCompletion) => void) | undefined;
  private owner: BrowserWindow | undefined;
  private batchOwner: BrowserWindow | undefined;
  private pending:
    | {
        requestId: string;
        settle(error?: string): void;
      }
    | undefined;

  constructor(private readonly options: CaptureWindowOptions) {}

  configure(window: BrowserWindow, settings: ScreenCaptureSettings) {
    this.settings.set(window.id, settings);
    if (this.options.targetWindow()?.id === window.id) this.activate(window);
  }

  activate(window: BrowserWindow) {
    if (this.stopped) return;
    const settings = this.settings.get(window.id);
    const next = captureAccelerator(settings?.shortcut ?? DEFAULT_CAPTURE_SHORTCUT);
    // Never arm a microphone shortcut before the user's saved bindings arrive, or in
    // a hidden test process running beside the user's Cake.
    const talk = captureAccelerator(
      this.options.hidden ? "" : (settings?.talkAndDrawShortcut ?? ""),
    );
    // A different window may use this key for ordinary screenshots. A stale recording
    // binding must never answer it, even if the replacement registration fails.
    if (this.talkAndDrawAccelerator && (talk !== this.talkAndDrawAccelerator || talk === next)) {
      globalShortcut.unregister(this.talkAndDrawAccelerator);
      this.talkAndDrawAccelerator = "";
    }
    // Claim a replacement before giving up a working screenshot shortcut. An OS
    // conflict with one action shouldn't prevent us from registering the other.
    let failure;
    if (next !== this.accelerator) {
      if (next) failure = this.register(next);
      if (!failure) {
        if (this.accelerator) globalShortcut.unregister(this.accelerator);
        this.accelerator = next;
      }
    }
    if (talk && !this.talkAndDrawAccelerator) {
      if (talk === next || talk === this.accelerator)
        throw new Error("Choose a different shortcut for Talk & Draw and screen capture.");
      const error = this.register(talk, true);
      if (error) throw error;
      this.talkAndDrawAccelerator = talk;
    }
    if (failure) throw failure;
  }

  private register(key: string, talkAndDraw?: true) {
    const request = () => {
      if (this.batchOwner?.isDestroyed()) this.batchOwner = undefined;
      const target = this.batchOwner ?? this.options.targetWindow();
      if (target) {
        if (talkAndDraw) this.options.requestCapture(target, true);
        else this.options.requestCapture(target);
      } else if (!this.options.hidden)
        dialog.showErrorBox(
          "Screen capture",
          "Open a Cake window and chat before capturing an attachment.",
        );
    };
    if (key === this.options.reservedShortcut?.() || !globalShortcut.register(key, request))
      return new Error(
        `The ${talkAndDraw ? "Talk & Draw" : "screen capture"} global shortcut is unavailable. Choose a different shortcut in Screen Capture settings.`,
      );
  }

  release(window: BrowserWindow) {
    this.settings.delete(window.id);
    if (this.batchOwner === window) this.batchOwner = undefined;
  }

  async start(
    owner: BrowserWindow,
    routing: CapturePreferences,
    signal: AbortSignal,
  ): Promise<CaptureCompletion> {
    if (this.stopped) throw new Error("Screen capture has shut down");
    if (signal.aborted || owner.isDestroyed()) return { annotationColor: routing.annotationColor };
    if (this.capturing) throw new Error("A screen capture is already open");
    if (this.batchOwner?.isDestroyed()) this.batchOwner = undefined;
    if (this.batchOwner && this.batchOwner !== owner)
      throw new Error("Continue or end the screenshot batch in the window where it started.");
    // Reloading the owning renderer discards its in-memory batch, not attached draft content.
    if (!routing.batch) this.batchOwner = undefined;
    this.owner = owner;
    this.capturing = true;
    const started = performance.now();
    const done = Promise.withResolvers<void>();
    let result: CaptureCompletion = { annotationColor: routing.annotationColor };
    const complete = (completion = result) => {
      if (this.complete !== complete) return;
      this.complete = undefined;
      result = completion;
      done.resolve();
    };
    this.complete = complete;
    const finished = () => this.complete !== complete || owner.isDestroyed();
    const cancel = () => complete();
    const ownerContents = owner.webContents;
    signal.addEventListener("abort", cancel, { once: true });
    owner.once("closed", cancel);
    ownerContents.once("render-process-gone", cancel);
    try {
      if (
        process.platform === "darwin" &&
        systemPreferences.getMediaAccessStatus("screen") === "denied"
      )
        throw new Error(
          "Allow Cake in System Settings → Privacy & Security → Screen & System Audio Recording, then restart Cake.",
        );
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const width = Math.round(display.size.width * display.scaleFactor);
      const height = Math.round(display.size.height * display.scaleFactor);
      // Take the still before opening the overlay, so the toolbar can never enter the capture.
      const sources = await Promise.race([
        desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width, height },
          fetchWindowIcons: false,
        }),
        done.promise,
      ]);
      if (!sources || finished()) return result;
      const acquired = performance.now();
      const source = sources.find((entry) => entry.display_id === String(display.id));
      if (!source || source.thumbnail.isEmpty())
        throw new Error("Screen capture is unavailable. Check Cake's screen-recording permission.");
      const pixels = source.thumbnail.getSize();
      const automaticTopInset = await Promise.race([
        automaticCaptureTopInset(process.platform, display, pixels.height, signal),
        done.promise,
      ]);
      if (automaticTopInset === undefined || finished()) return result;
      // The drop-down Cake Chat has no capture settings of its own; use a main window's.
      const settings = this.settings.get(owner.id) ?? [...this.settings.values()].at(-1);
      this.snapshot = {
        automaticTopInset,
        image: source.thumbnail.toDataURL(),
        routing,
        width: pixels.width,
        height: pixels.height,
        maxDimension: settings?.maxDimension ?? DEFAULT_CAPTURE_MAX_DIMENSION,
      };
      const prepared = performance.now();
      for (let attempt = 1; !finished(); attempt++) {
        const opening = performance.now();
        // Only the panel moves. Inset, image, and drawing coordinates belong to the still.
        const editor =
          startsCaptureRecording(routing) && settings?.autoPlaceTalkAndDraw !== false
            ? talkAndDrawDisplay(display, screen.getAllDisplays())
            : display;
        const overlay = new BrowserWindow({
          ...editor.bounds,
          show: false,
          frame: false,
          // macOS panels cover fullscreen Spaces without changing the app's activation policy.
          type: process.platform === "darwin" ? "panel" : undefined,
          resizable: false,
          movable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          enableLargerThanScreen: true,
          webPreferences: {
            preload: this.options.preloadPath,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
          },
        });
        this.overlay = overlay;
        markCakeWindow(overlay.webContents);
        const contents = overlay.webContents;
        const lost = Promise.withResolvers<string>();
        const rendererGone = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) =>
          lost.resolve(`renderer-${details.reason}`);
        overlay.once("closed", cancel);
        contents.once("render-process-gone", rendererGone);
        try {
          overlay.setAlwaysOnTop(true, "screen-saver");
          // On macOS this API implicitly hides the Dock and transforms the *whole app* into a
          // UIElementApplication, which can leave its menu bar unresponsive after capture.
          // The panel already supplies all-Spaces/fullscreen behavior without that transition.
          if (process.platform !== "darwin")
            overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
          overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
          overlay.webContents.on("will-navigate", (event) => event.preventDefault());
          const loading = performance.now();
          const diagnostic = () => ({
            attempt,
            source: this.options.rendererUrl ? "url" : "file",
            acquisitionMs: Math.round(acquired - started),
            preparationMs: Math.round(prepared - acquired),
            windowMs: Math.round(loading - opening),
            navigationMs: Math.round(performance.now() - loading),
          });
          const deadline = Promise.withResolvers<string>();
          const timer = setTimeout(() => deadline.resolve("timeout"), EDITOR_LOAD_MS);
          // Only the winner can show a window. A discarded Electron navigation may
          // settle much later, even after another capture owns the editor.
          let failure;
          try {
            failure = await Promise.race([
              done.promise,
              lost.promise,
              deadline.promise,
              this.loadEditor(overlay).catch(loadFailure),
            ]);
          } finally {
            clearTimeout(timer);
          }
          if (finished() || overlay.isDestroyed()) return result;
          if (failure) {
            console.warn("[cake] Screenshot editor startup failed", {
              ...diagnostic(),
              reason: failure,
            });
            if (attempt === 1) continue;
            throw new Error(
              "The screenshot editor couldn't open after two attempts. Try capturing again. If it keeps failing, restart Cake.",
            );
          }
          if (attempt === 2) console.info("[cake] Screenshot editor recovered", diagnostic());
          if (!this.options.hidden) {
            overlay.show();
            overlay.focus();
          }
          const loss = await Promise.race([done.promise, lost.promise]);
          if (loss && !finished()) {
            console.warn("[cake] Screenshot editor closed unexpectedly", { attempt, reason: loss });
            throw new Error("The screenshot editor closed unexpectedly. Try capturing again.");
          }
          return result;
        } finally {
          overlay.removeListener("closed", cancel);
          contents.removeListener("render-process-gone", rendererGone);
          this.overlay = undefined;
          this.pending?.settle("The screen capture was closed.");
          if (!overlay.isDestroyed()) overlay.destroy();
        }
      }
      return result;
    } finally {
      signal.removeEventListener("abort", cancel);
      owner.removeListener("closed", cancel);
      ownerContents.removeListener("render-process-gone", cancel);
      this.complete = undefined;
      this.snapshot = undefined;
      this.owner = undefined;
      this.capturing = false;
    }
  }

  private async loadEditor(overlay: BrowserWindow) {
    if (this.options.rendererUrl) {
      const url = new URL(this.options.rendererUrl);
      url.searchParams.set("screenCapture", "1");
      await overlay.loadURL(url.href);
    } else await overlay.loadFile(this.options.rendererPath, { query: { screenCapture: "1" } });
  }

  state(senderId: number): ScreenCaptureSnapshot {
    if (this.overlay?.webContents.id !== senderId || !this.snapshot || !this.complete)
      throw new Error("This window does not own an active screen capture");
    return this.snapshot;
  }

  private decodeImage(image: string, maxDimension: number) {
    if (!image.startsWith("data:image/png;base64,"))
      throw new Error("Screen captures must be PNG images");
    let result = nativeImage.createFromDataURL(image);
    if (result.isEmpty()) throw new Error("The captured image could not be decoded");
    const size = result.getSize();
    const output = captureOutputSize(size.width, size.height, maxDimension);
    if (size.width !== output.width || size.height !== output.height)
      result = result.resize({ ...output, quality: "best" });
    if (result.toPNG().toString("base64").length > 20_000_000)
      throw new Error("The captured image is too large. Lower the maximum image dimension.");
    return result;
  }

  async copy(senderId: number, capture: { image: string; annotationText: string }) {
    const snapshot = this.state(senderId);
    const image = this.decodeImage(capture.image, snapshot.maxDimension);
    await clipboard.write([
      new ClipboardItem({
        "image/png": new Blob([new Uint8Array(image.toPNG())], { type: "image/png" }),
        "text/plain": capture.annotationText,
      }),
    ]);
  }

  async finish(
    senderId: number,
    capture: CaptureSubmission | undefined,
    completion: CaptureCompletion,
  ) {
    const snapshot = this.state(senderId);
    if (this.pending) throw new Error("The screenshot is already being attached.");
    if (capture) {
      const owner = this.owner!;
      const { image, closeUps, ...details } = capture;
      const png = (source: string) =>
        this.decodeImage(source, snapshot.maxDimension).toPNG().toString("base64");
      const result = {
        ...details,
        data: png(image),
        ...(closeUps && {
          closeUps: closeUps.map((sheet) => ({ marks: sheet.marks, data: png(sheet.image) })),
        }),
      };
      const requestId = randomUUID();
      // Keep the original editor (and its unflattened marks) until the owning composer accepts.
      await new Promise<void>((resolve, reject) => {
        this.pending = {
          requestId,
          settle: (error) => {
            this.pending = undefined;
            if (error !== undefined) reject(new Error(error));
            else {
              this.batchOwner = capture.next ? owner : undefined;
              this.dismiss(completion);
              resolve();
            }
          },
        };
        if (!this.options.requestAttachment(owner, { requestId, result }))
          this.pending.settle(
            "The destination window could not receive the screenshot. Try again.",
          );
      });
    } else {
      if (completion.endBatch) this.batchOwner = undefined;
      this.dismiss(completion);
    }
  }

  respondToAttachment(senderId: number, requestId: string, error?: string) {
    if (this.owner?.webContents.id !== senderId || this.pending?.requestId !== requestId)
      throw new Error("This window does not own the pending screenshot attachment");
    this.pending.settle(error);
  }

  private dismiss(completion: CaptureCompletion) {
    this.overlay?.hide();
    this.complete?.(completion);
  }

  stop() {
    this.stopped = true;
    if (this.accelerator) globalShortcut.unregister(this.accelerator);
    this.accelerator = "";
    if (this.talkAndDrawAccelerator) globalShortcut.unregister(this.talkAndDrawAccelerator);
    this.talkAndDrawAccelerator = "";
    this.complete?.();
    if (this.overlay && !this.overlay.isDestroyed()) this.overlay.destroy();
    this.settings.clear();
  }
}
