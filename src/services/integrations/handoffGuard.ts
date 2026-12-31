import { Effect } from "effect";
import type { SessionBindingStorage } from "../storage/SessionBindingStorage";
import type { CakeSessionHandle, SessionRuntimeError } from "./CakeSessionRuntimes";
import { runtimeError } from "./commands";

/** Check at execution, not just acquisition: a renderer or agent can keep its lease
 * across handoff. Reads, snapshots and subscriptions still use the original handle. */
export function guardHandoff(
  storage: SessionBindingStorage["Service"],
  id: string,
  handle: CakeSessionHandle,
): CakeSessionHandle {
  if (handle.profile !== "ProjectSession") return handle;
  const guard =
    <Args extends unknown[], A>(
      operation: (...args: Args) => Effect.Effect<A, SessionRuntimeError>,
    ) =>
    (...args: Args) =>
      storage
        .withAdmission(
          id,
          "write",
          Effect.suspend(() => operation(...args)),
        )
        .pipe(Effect.mapError((error) => runtimeError("handoff", error)));
  return {
    ...handle,
    switchModel: guard(handle.switchModel),
    recover: guard(handle.recover),
    submit: guard(handle.submit),
    prompt: guard(handle.prompt),
    steer: guard(handle.steer),
    followUp: guard(handle.followUp),
    reorderPendingMessage: guard(handle.reorderPendingMessage),
    clearQueue: guard(handle.clearQueue),
    cancelSteering: guard(handle.cancelSteering),
    updateQueuedMessage: guard(handle.updateQueuedMessage),
    setQueuePaused: guard(handle.setQueuePaused),
    removeQueuedMessage: guard(handle.removeQueuedMessage),
    steerQueuedMessage: guard(handle.steerQueuedMessage),
    sendQueuedMessageNow: guard(handle.sendQueuedMessageNow),
    editMessage: guard(handle.editMessage),
    setUserMessageMarkdown: guard(handle.setUserMessageMarkdown),
    abort: guard(handle.abort),
    ...(handle.stopAfterStep ? { stopAfterStep: guard(handle.stopAfterStep) } : null),
    queueCommand: guard(handle.queueCommand),
    executeCommand: guard(handle.executeCommand),
    applyConfiguration: guard(handle.applyConfiguration),
    setModel: guard(handle.setModel),
    setFastMode: guard(handle.setFastMode),
    setThinkingLevel: guard(handle.setThinkingLevel),
    setPiSetting: guard(handle.setPiSetting),
    navigate: guard(handle.navigate),
    compact: guard(handle.compact),
    compactIfIdle: guard(handle.compactIfIdle),
    toolPruneIfIdle: guard(handle.toolPruneIfIdle),
    rename: guard(handle.rename),
    fork: guard(handle.fork),
    toolPrune: guard(handle.toolPrune),
    notifySubagentCompletion: guard(handle.notifySubagentCompletion),
    reload: guard(handle.reload),
    callCakeOperation: guard(handle.callCakeOperation),
    callCakeTool: guard(handle.callCakeTool),
    dispatchExtensionCompanionAction: guard(handle.dispatchExtensionCompanionAction),
    ...(handle.cancelScheduledInput
      ? { cancelScheduledInput: guard(handle.cancelScheduledInput) }
      : null),
  };
}
