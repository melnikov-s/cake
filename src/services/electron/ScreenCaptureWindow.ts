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
  DEFAULT_CAPTURE_MAX_DIMENSION,
  DEFAULT_CAPTURE_SHORTCUT,
  type CapturePreferences,
  type CaptureAttachmentRequest,
  type CaptureSubmission,
  type CaptureCompletion,
  type ScreenCaptureSettings,
  type ScreenCaptureSnapshot,
} from "../../contracts/desktop/screen-capture-data";

import { automaticCaptureTopInset } from "./screen-capture-geometry";

interface CaptureWindowOptions {
  readonly preloadPath: string;
  readonly rendererPath: string;
  readonly rendererUrl?: string;
  /** Background test instances: never show native UI, including the overlay and alerts. */
  readonly hidden: boolean;
  readonly targetWindow: () => BrowserWindow | undefined;
  readonly requestCapture: (window: BrowserWindow) => void;
  readonly requestAttachment: (owner: BrowserWindow, request: CaptureAttachmentRequest) => boolean;
}

/** Native boundary: one capture at a time, with its window and pixels owned until completion.
 * No files are created; Copy explicitly writes both native clipboard formats.
 * The caller's aborted RPC tears down the overlay.
 */
export class ScreenCaptureWindow {
  private readonly settings = new Map<number, ScreenCaptureSettings>();
  private accelerator = "";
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
    const settings = this.settings.get(window.id) ?? {
      shortcut: DEFAULT_CAPTURE_SHORTCUT,
      maxDimension: DEFAULT_CAPTURE_MAX_DIMENSION,
    };
    const next = captureAccelerator(settings.shortcut);
    if (next === this.accelerator) return;
    // Register before removing the old shortcut so a collision never disables the working one.
    if (
      next &&
      !globalShortcut.register(next, () => {
        if (this.batchOwner?.isDestroyed()) this.batchOwner = undefined;
        const target = this.batchOwner ?? this.options.targetWindow();
        if (target) this.options.requestCapture(target);
        // macOS delivers a global shortcut to every process that registered it. A windowless
        // test instance left running beside the user's Cake must not answer its capture.
        else if (!this.options.hidden)
          dialog.showErrorBox(
            "Screen capture",
            "Open a Cake window and chat before capturing an attachment.",
          );
      })
    )
      throw new Error(
        "That global shortcut is unavailable. Choose a different shortcut in Screen Capture settings.",
      );
    if (this.accelerator) globalShortcut.unregister(this.accelerator);
    this.accelerator = next;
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
    if (signal.aborted) return { annotationColor: routing.annotationColor };
    if (this.capturing) throw new Error("A screen capture is already open");
    if (this.batchOwner?.isDestroyed()) this.batchOwner = undefined;
    if (this.batchOwner && this.batchOwner !== owner)
      throw new Error("Continue or end the screenshot batch in the window where it started.");
    // Reloading the owning renderer discards its in-memory batch, not attached draft content.
    if (!routing.batch) this.batchOwner = undefined;
    this.owner = owner;
    this.capturing = true;
    const onAbort = () => this.complete?.();
    signal.addEventListener("abort", onAbort, { once: true });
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
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      });
      if (this.stopped || signal.aborted || owner.isDestroyed())
        return { annotationColor: routing.annotationColor };
      const source = sources.find((entry) => entry.display_id === String(display.id));
      if (!source || source.thumbnail.isEmpty())
        throw new Error("Screen capture is unavailable. Check Cake's screen-recording permission.");
      const pixels = source.thumbnail.getSize();
      const automaticTopInset = await automaticCaptureTopInset(
        process.platform,
        display,
        pixels.height,
        signal,
      );
      if (this.stopped || signal.aborted || owner.isDestroyed())
        return { annotationColor: routing.annotationColor };
      this.snapshot = {
        automaticTopInset,
        image: source.thumbnail.toDataURL(),
        routing,
        width: pixels.width,
        height: pixels.height,
        // The drop-down Cake Chat has no capture settings of its own; use a main window's.
        maxDimension:
          (this.settings.get(owner.id) ?? [...this.settings.values()].at(-1))?.maxDimension ??
          DEFAULT_CAPTURE_MAX_DIMENSION,
      };
      const overlay = new BrowserWindow({
        ...display.bounds,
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
      overlay.setAlwaysOnTop(true, "screen-saver");
      // On macOS this API implicitly hides the Dock and transforms the *whole app* into a
      // UIElementApplication, which can leave its menu bar unresponsive after capture.
      // The panel already supplies all-Spaces/fullscreen behavior without that transition.
      if (process.platform !== "darwin")
        overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      overlay.webContents.on("will-navigate", (event) => event.preventDefault());
      const result = new Promise<CaptureCompletion>((resolve) => {
        this.complete = (completion = { annotationColor: routing.annotationColor }) => {
          this.complete = undefined;
          resolve(completion);
        };
        overlay.on("closed", () => this.complete?.());
        overlay.webContents.on("render-process-gone", () => this.complete?.());
      });
      const ownerClosed = () => this.complete?.();
      owner.once("closed", ownerClosed);
      try {
        if (this.options.rendererUrl) {
          const url = new URL(this.options.rendererUrl);
          url.searchParams.set("screenCapture", "1");
          await overlay.loadURL(url.href);
        } else await overlay.loadFile(this.options.rendererPath, { query: { screenCapture: "1" } });
        if (signal.aborted) this.complete?.();
        else if (!this.options.hidden) {
          overlay.show();
          overlay.focus();
        }
        return await result;
      } finally {
        owner.removeListener("closed", ownerClosed);
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.complete = undefined;
      this.snapshot = undefined;
      this.owner = undefined;
      this.pending?.settle("The screen capture was closed.");
      if (this.overlay && !this.overlay.isDestroyed()) this.overlay.destroy();
      this.overlay = undefined;
      this.capturing = false;
    }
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
      const { image, ...details } = capture;
      const data = this.decodeImage(image, snapshot.maxDimension).toPNG().toString("base64");
      const requestId = randomUUID();
      // Keep the original editor (and its unflattened marks) until the owning composer accepts.
      await new Promise<void>((resolve, reject) => {
        this.pending = {
          requestId,
          settle: (error) => {
            this.pending = undefined;
            if (error !== undefined) reject(new Error(error));
            else {
              this.batchOwner = capture.advanceBy !== undefined ? owner : undefined;
              this.dismiss(completion);
              resolve();
            }
          },
        };
        if (!this.options.requestAttachment(owner, { requestId, result: { data, ...details } }))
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
    this.complete?.();
    if (this.overlay && !this.overlay.isDestroyed()) this.overlay.destroy();
    this.settings.clear();
  }
}
