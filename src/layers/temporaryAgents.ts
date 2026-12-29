import { Effect } from "effect";
import { unusableModel } from "../contracts/pi/model-data";
import type { RunTemporaryAgent } from "../contracts/pi/temporary-agent";
import type { PiModels } from "../services/pi/PiModels";
import { temporaryAgentRunner } from "../services/pi/runtime/temporary-agent";
import type { RunInOperation } from "../utils/promise-operation";

/** Runs temporary agents, after a check that says why the user's chosen model can't be used. */
export const temporaryAgents =
  (
    models: PiModels["Service"],
    location: Parameters<typeof temporaryAgentRunner>[0],
    run: RunInOperation,
  ): RunTemporaryAgent =>
  async (task) => {
    await run(models.resolve(task.selection).pipe(Effect.mapError(unusableModel)), {
      signal: task.signal,
    });
    return temporaryAgentRunner(location)(task);
  };
