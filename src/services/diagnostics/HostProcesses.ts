import type { OwnProcess } from "../../contracts/application/process-use";
import type { ResourceName } from "../../contracts/application/resource-use";

/** One of Cake's windows that is on the screen. */
export interface WatchedWindow {
  readonly id: number;
  /** Resolves when the window's main thread has answered, and fails when it is gone. */
  readonly ask: () => Promise<void>;
  /** The JavaScript stack of a window that does not answer. */
  readonly stack: () => Promise<string | undefined>;
  /** Processor time that its process has used. */
  readonly cpuMs: () => number | undefined;
}

/** What a desktop knows about Cake's other processes. A standalone server has only its own. */
export interface HostProcesses {
  /** Processes known to be Cake's, or to run its widgets. Anything not named is not counted. */
  readonly list: () => readonly OwnProcess[];
  /** Parts that right now also work for pages that are not Cake's, and cannot be split. */
  readonly shared: () => ReadonlySet<string>;
  /** Whether someone has been using Cake since then, so that its CPU use is wanted. */
  readonly inUse: (since: number) => boolean;
  /** Windows whose main thread has to respond. */
  readonly windows: () => readonly WatchedWindow[];
  /** What the code in Cake's windows is doing. Code locations and counts, never content. */
  readonly inspectWindows: (
    resource: ResourceName,
    signal: AbortSignal,
  ) => Promise<readonly object[]>;
}

export const noHostProcesses: HostProcesses = {
  list: () => [],
  shared: () => new Set(),
  inUse: () => false,
  windows: () => [],
  inspectWindows: () => Promise.resolve([]),
};
