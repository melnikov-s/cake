import { _electron as playwrightElectron } from "@playwright/test";
import electronExecutable from "electron";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";
import { closeWithDetails } from "./electron-failure-details.mjs";
import { recordedLaunch } from "./used-code/playwright.mjs";

const executablePath = fileURLToPath(new URL("./electron-queue-executable.sh", import.meta.url));
const shim = fileURLToPath(new URL("./electron-queue-executable.mjs", import.meta.url));
const background = fileURLToPath(new URL("./electron-background-preload.mjs", import.meta.url));

// The executable handshake, not app code after startup, registers detached
// Electron groups with the supervisor before any real application is started.
export const _electron = {
  /**
   * Launches are serialized within one Playwright worker: close the current application first.
   * `alongsideCurrentApplication` starts a second desktop client while the current one stays
   * open, for tests of several desktops sharing one backend.
   *
   * Every launch stays in the background: it cannot show or focus a window. `foreground` lifts
   * that for a test of native focus, and only when the user allowed it for this run.
   *
   * Launches play no sound. Dictation runs on the clock of the audio output, and with the lid
   * closed the Mac's speakers report running but never advance it. Without an output device,
   * Chromium uses its own clock.
   */
  async launch({
    alongsideCurrentApplication = false,
    foreground = false,
    framePointer = false,
    ...options
  } = {}) {
    if (foreground && process.env.CAKE_ELECTRON_FOREGROUND_TESTS !== "1")
      throw new Error(
        "A foreground launch puts a window on the user's screen. Ask the user first, then set CAKE_ELECTRON_FOREGROUND_TESTS=1.",
      );
    const socketPath = process.env.CAKE_ELECTRON_QUEUE_SOCKET;
    if (!socketPath)
      throw new Error(
        "Use the repository Playwright config or `pnpm electron:run node <script>` to launch Electron.",
      );
    // A packaged app ignores `-r`; its own entry installs the same guard.
    const preload = foreground || options.executablePath ? [] : ["-r", background];
    const recording = recordedLaunch();
    const application = await playwrightElectron.launch({
      ...options,
      args: [...preload, ...recording.args, ...(options.args ?? []), "--disable-audio-output"],
      executablePath,
      env: {
        // Some specs supply a clean environment. Xvfb needs both the display and its cookie.
        ...(process.platform === "linux"
          ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }
          : {}),
        ...(options.env ?? process.env),
        // Electron offscreen rendering doesn't route pointer events to child frame views.
        CAKE_ELECTRON_OFFSCREEN:
          process.platform === "linux" &&
          !framePointer &&
          process.env.CAKE_ELECTRON_OFFSCREEN === "1"
            ? "1"
            : "",
        ...recording.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_FOREGROUND_TESTS: foreground ? "1" : "",
        CAKE_ELECTRON_QUEUE_SOCKET: socketPath,
        CAKE_QUEUED_ELECTRON_NODE: process.execPath,
        CAKE_QUEUED_ELECTRON_SHIM: shim,
        CAKE_QUEUED_ELECTRON_EXECUTABLE: options.executablePath ?? electronExecutable,
        CAKE_ELECTRON_QUEUE_ALONGSIDE: alongsideCurrentApplication ? "1" : "",
        CAKE_ELECTRON_QUEUE_WORKER: process.env.TEST_PARALLEL_INDEX ?? "",
      },
    });
    const close = application.close.bind(application);
    application.close = () => closeWithDetails(application, options.env?.CAKE_HOME, close);
    return application;
  },
};
