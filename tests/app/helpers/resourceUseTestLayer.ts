import { Layer } from "effect";
import {
  noHostProcesses,
  type HostProcesses,
} from "../../../src/services/diagnostics/HostProcesses";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { makeSubagentStorageTestLayer } from "./subagentStorageFixture";

/** The state that tells whether agents work and what Cake was doing: nothing, unless added. */
export const quietWorkLayer = Layer.mergeAll(
  fakeManagedWorktrees(),
  fakeRendererRequestCoordinator(),
  SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer([]))),
);

/** Checks without profiling, which would take seconds of real time. */
export const monitorOptions = (host: Partial<HostProcesses> = {}) => ({
  host: { ...noHostProcesses, ...host },
  logFile: "/nonexistent/desktop.log",
  inspectMain: () => Promise.resolve(undefined),
});
