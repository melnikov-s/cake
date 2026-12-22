import { Effect } from "effect";
import type { IntegrationRun } from "../../../src/integration-sdk";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { runtimeError } from "../../../src/services/integrations/commands";
import { trackSharedRun } from "../../../src/services/integrations/shared-run";

/** Other people also use the runs of these sessions. The gate is the real one; only the
 * integration that would report the run is missing. */
export function shareRuns(
  sessions: CakeSessionRuntimes["Service"],
  run: (sessionId: string) => IntegrationRun | undefined,
) {
  const stops: { sessionId: string; confirmSharedRun: string | undefined }[] = [];
  const share = (sessionId: string, handle: CakeSessionHandle): CakeSessionHandle => {
    const checkStop = (confirmSharedRun?: string) =>
      Effect.try({
        try: () => {
          const current = run(sessionId);
          const tracker = trackSharedRun();
          tracker.report({ messages: [], streaming: true, ...(current ? { run: current } : null) });
          tracker.admit(confirmSharedRun);
        },
        catch: (error) => runtimeError("stop", error),
      });
    return {
      ...handle,
      checkStop,
      abort: (stop, confirmSharedRun) =>
        checkStop(confirmSharedRun).pipe(
          Effect.andThen(Effect.sync(() => stops.push({ sessionId, confirmSharedRun }))),
          Effect.andThen(handle.abort(stop)),
        ),
    };
  };
  return {
    stops,
    sessions: CakeSessionRuntimes.of({
      ...sessions,
      acquire: (options) =>
        sessions
          .acquire(options)
          .pipe(Effect.map((handle) => share(options.runtime.sessionId ?? "", handle))),
      acquireSession: (sessionId) =>
        sessions.acquireSession(sessionId).pipe(Effect.map((handle) => share(sessionId, handle))),
    }),
  };
}
