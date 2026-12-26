import type { OwnProcess } from "../../contracts/application/process-use";
import type { ResourceName } from "../../contracts/application/resource-use";

/** What a desktop knows about Cake's other processes. A standalone server has only its own. */
export interface HostProcesses {
  /** Processes known to be Cake's, or to run its widgets. Anything not named is not counted. */
  readonly list: () => readonly OwnProcess[];
  /** Parts that right now also work for pages that are not Cake's, and cannot be split. */
  readonly shared: () => ReadonlySet<string>;
  /** Whether someone has been using Cake since then, so that its CPU use is wanted. */
  readonly inUse: (since: number) => boolean;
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
  inspectWindows: () => Promise.resolve([]),
};
