import { Effect, Layer } from "effect";
import type { FreezeReading } from "../../../src/contracts/application/freezes";
import { networkLimits, type NetworkReading } from "../../../src/contracts/application/network-use";
import { AbandonedHelpers } from "../../../src/services/diagnostics/AbandonedHelpers";
import { Freezes } from "../../../src/services/diagnostics/Freezes";
import {
  noHostProcesses,
  type HostProcesses,
} from "../../../src/services/diagnostics/HostProcesses";
import { noTraffic } from "../../../src/services/diagnostics/network-history";
import { NetworkUse } from "../../../src/services/diagnostics/NetworkUse";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { makeSubagentStorageTestLayer } from "./subagentStorageFixture";

export const quietNetwork: NetworkReading = {
  countedSince: null,
  lastHour: noTraffic,
  lastDay: noTraffic,
  limits: networkLimits,
  warning: null,
};
export const quietFreezes: FreezeReading = {
  watchingMain: true,
  lastHour: { count: 0, longestSeconds: 0 },
  lastDay: { count: 0, longestSeconds: 0 },
  recent: [],
  limits: { seconds: 5 },
  warning: null,
};
export const quietNetworkLayer = Layer.succeed(
  NetworkUse,
  NetworkUse.of({
    read: () => Effect.succeed(quietNetwork),
    check: () => Effect.succeed({ reading: quietNetwork, news: [] }),
  }),
);
export const quietHelpersLayer = Layer.succeed(
  AbandonedHelpers,
  AbandonedHelpers.of({
    read: () => Effect.succeed(null),
    check: () => Effect.succeed(undefined),
  }),
);
export const quietFreezesLayer = Layer.succeed(
  Freezes,
  Freezes.of({
    read: () => Effect.succeed(quietFreezes),
    check: () => Effect.succeed({ reading: quietFreezes, news: [] }),
  }),
);
export const quietMonitorsLayer = Layer.mergeAll(
  quietNetworkLayer,
  quietHelpersLayer,
  quietFreezesLayer,
);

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
