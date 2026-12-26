import { join } from "node:path";
import { Layer } from "effect";
import { makeBackendLoggingLive } from "./BackendLoggingLive";
import { OperationRecorder } from "./operation-recorder";
import { makeOperationalLogsLive } from "./OperationalLogs";
import { makeOperationTracesLive, recordOperations } from "./OperationTraces";

/** Cake's log, its record of recent operations, and the reading side of both. */
export const makeDiagnosticsLive = (
  directory: string,
  host: "desktop" | "server",
  options: { readonly isLong: (operation: string) => boolean },
) => {
  const recorder = new OperationRecorder(options);
  return Layer.mergeAll(
    recordOperations(recorder),
    makeOperationalLogsLive(directory),
    makeOperationTracesLive(join(directory, "traces"), recorder),
  ).pipe(Layer.provideMerge(makeBackendLoggingLive(directory, host, { recorder })));
};
