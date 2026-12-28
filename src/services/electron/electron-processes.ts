import { setTimeout as delay } from "node:timers/promises";
import { Predicate } from "effect";
import {
  BrowserWindow,
  powerMonitor,
  webContents,
  type App,
  type ProcessMetric,
  type WebContents,
} from "electron";
import { WIDGETS, WINDOWS, type OwnProcess } from "../../contracts/application/process-use";
import type { ResourceName } from "../../contracts/application/resource-use";
import type { HostProcesses } from "../diagnostics/HostProcesses";
import {
  ALLOCATION_PROFILE_MS,
  ALLOCATION_SAMPLING_BYTES,
  CPU_PROFILE_MS,
  CPU_SAMPLING_MICROSECONDS,
} from "../diagnostics/main-process-evidence";
import { nativeHelpers, nativeHelpersUsedSince } from "../diagnostics/native-helpers";
import {
  summarizeAllocations,
  summarizeCpuProfile,
  type AllocationNode,
  type CpuProfile,
} from "../diagnostics/profile-summary";
import { inlineWidgetScheme } from "../widgets/inline-widget-document-registry";
import { isCakeWindow } from "./cake-windows";

/** The helpers Electron runs for any window. One it starts for a page's own feature is not here. */
const helperNames = new Map([
  ["network.mojom.NetworkService", "Network"],
  ["audio.mojom.AudioService", "Sound"],
  ["storage.mojom.StorageService", "Browser storage"],
  ["video_capture.mojom.VideoCaptureService", "Screen capture"],
]);
const helperName = ({ type, serviceName }: ProcessMetric) =>
  type === "GPU" ? "Graphics" : type === "Utility" ? helperNames.get(serviceName ?? "") : undefined;

const allContents = () => webContents.getAllWebContents().filter((item) => !item.isDestroyed());

/**
 * Chromium gives a widget's frame its own process, because its origin differs from the window's.
 * A process with one of Cake's documents is Cake's even if a widget should ever share it.
 */
function windowProcesses(contents: readonly WebContents[]) {
  const parts = new Map<number, string>();
  for (const { mainFrame } of contents)
    for (const frame of mainFrame.framesInSubtree)
      if (frame.url.startsWith(`${inlineWidgetScheme}:`)) parts.set(frame.osProcessId, WIDGETS);
  for (const { mainFrame } of contents) parts.set(mainFrame.osProcessId, WINDOWS);
  return [...parts].map(([pid, part]): OwnProcess => ({ pid, part }));
}

/**
 * A hidden window freezes nobody, and the system may give it little processor time. One with
 * developer tools can be paused on purpose. Automated runs keep all their windows hidden.
 */
function isWatched(contents: WebContents) {
  const window = BrowserWindow.fromWebContents(contents);
  const shown =
    process.env.CAKE_ELECTRON_SMOKE === "1" || (window?.isVisible() && !window.isMinimized());
  return Boolean(shown) && !contents.isDevToolsOpened();
}

/** Counts only. The attribute names are Cake's own. */
const countMounted = `({
  chats: document.querySelectorAll('[data-slot="session-pane"]').length,
  messageParts: document.querySelectorAll("[data-part-id]").length,
  elements: document.getElementsByTagName("*").length,
  frames: document.getElementsByTagName("iframe").length,
})`;
const COMMAND_TIMEOUT_MS = 5_000;

/**
 * Uses Chromium's debugging protocol on Cake's own window for as long as one profile takes. A
 * window that is frozen cannot answer; that is reported rather than waited for.
 */
async function inspectWindow(contents: WebContents, resource: ResourceName, signal: AbortSignal) {
  const window = { process: contents.getOSProcessId(), window: contents.id };
  const { debugger: connection } = contents;
  if (connection.isAttached()) return { ...window, unavailable: "already being debugged" };
  const command = async <Reply>(
    method: string,
    params?: Readonly<Record<string, string | number | boolean>>,
  ): Promise<Reply> => {
    const timeout = new AbortController();
    try {
      // SAFETY: Electron declares replies as `any`; each caller names the reply that Chromium's
      // protocol documents for its method.
      return await Promise.race([
        connection.sendCommand(method, params) as Promise<Reply>,
        delay(COMMAND_TIMEOUT_MS, undefined, { signal: timeout.signal }).then(() => {
          throw new Error(`no answer to ${method} within ${COMMAND_TIMEOUT_MS / 1_000} seconds`);
        }),
      ]);
    } finally {
      timeout.abort();
    }
  };
  try {
    connection.attach("1.3");
    const measure = async () => ({
      heap: await command("Runtime.getHeapUsage"),
      dom: await command("Memory.getDOMCounters"),
    });
    const mounted = await command<{ result: { value?: object } }>("Runtime.evaluate", {
      expression: countMounted,
      returnByValue: true,
    });
    const before = { ...window, mounted: mounted.result.value, ...(await measure()) };
    if (resource === "cpu") {
      await command("Profiler.enable");
      await command("Profiler.setSamplingInterval", { interval: CPU_SAMPLING_MICROSECONDS });
      await command("Profiler.start");
      await delay(CPU_PROFILE_MS, undefined, { signal });
      const { profile } = await command<{ profile: CpuProfile }>("Profiler.stop");
      return { ...before, cpuProfile: summarizeCpuProfile(profile) };
    }
    await command("HeapProfiler.startSampling", { samplingInterval: ALLOCATION_SAMPLING_BYTES });
    await delay(ALLOCATION_PROFILE_MS, undefined, { signal });
    const { profile } = await command<{ profile: { head: AllocationNode } }>(
      "HeapProfiler.stopSampling",
    );
    return {
      ...before,
      after: await measure(),
      seconds: ALLOCATION_PROFILE_MS / 1_000,
      allocations: summarizeAllocations(profile.head),
    };
  } catch (error) {
    return { ...window, unavailable: error instanceof Error ? error.message : String(error) };
  } finally {
    if (!contents.isDestroyed() && connection.isAttached()) connection.detach();
  }
}

export const makeElectronProcesses = (application: App): HostProcesses => ({
  list: () => {
    if (!application.isReady()) return nativeHelpers();
    const helpers = application.getAppMetrics().flatMap((metric): OwnProcess[] => {
      const part = helperName(metric);
      return part ? [{ pid: metric.pid, part }] : [];
    });
    return [...windowProcesses(allContents().filter(isCakeWindow)), ...helpers, ...nativeHelpers()];
  },
  shared: () => {
    const contents = allContents();
    const hosted =
      contents.some((item) => !isCakeWindow(item)) ||
      windowProcesses(contents).some(({ part }) => part === WIDGETS);
    return new Set(hosted ? ["Graphics", ...helperNames.values()] : []);
  },
  inUse: (since) =>
    nativeHelpersUsedSince(since) ||
    (BrowserWindow.getFocusedWindow() !== null &&
      powerMonitor.getSystemIdleTime() * 1_000 < Date.now() - since),
  windows: () =>
    allContents()
      .filter((contents) => isCakeWindow(contents) && isWatched(contents))
      .map((contents) => ({
        id: contents.id,
        ask: async () => {
          await contents.mainFrame.executeJavaScript("0");
        },
        stack: async () => {
          const stack = await contents.mainFrame.collectJavaScriptCallStack();
          return Predicate.isString(stack) ? stack : undefined;
        },
        cpuMs: () => {
          if (contents.isDestroyed()) return undefined;
          const pid = contents.getOSProcessId();
          const metric = application.getAppMetrics().find((entry) => entry.pid === pid);
          const seconds = metric?.cpu.cumulativeCPUUsage;
          return seconds === undefined ? undefined : seconds * 1_000;
        },
      })),
  inspectWindows: (resource, signal) =>
    resource !== "cpu" && resource !== "memory"
      ? Promise.resolve([])
      : Promise.all(
          allContents()
            .filter(isCakeWindow)
            .map((contents) => inspectWindow(contents, resource, signal)),
        ),
});
