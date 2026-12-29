import { Effect } from "effect";
import type { PiModelCatalogError, PiModelResolutionError } from "../contracts/pi/model-data";
import type { RunTemporaryAgent } from "../contracts/pi/temporary-agent";
import type { PiModels } from "../services/pi/PiModels";
import { temporaryAgentRunner } from "../services/pi/runtime/temporary-agent";
import type { RunInOperation } from "../utils/promise-operation";

/** These errors have a reason but no text. */
const unusableModel = (error: PiModelResolutionError | PiModelCatalogError) => {
  if (error._tag === "PiModelCatalogError") return error;
  const reasons = {
    UnknownPiModelError: "is not in the model list",
    UnauthenticatedPiModelError: "has no sign-in or API key",
    UnavailablePiModelError: "is not available",
    UnsupportedThinkingLevelError: "does not support the chosen thinking level",
    UnsupportedFastModeError: "has no fast mode",
  };
  return new Error(`the model ${error.provider}/${error.modelId} ${reasons[error._tag]}`);
};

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
