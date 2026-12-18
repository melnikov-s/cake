import type { LocalPiRuntime } from "../../contracts/agent-runtime";

/** Preserve the existing intent when the binding cannot prove the outcome. */
export class RecoveryUncertainError extends Error {
  override readonly name = "RecoveryUncertainError";
}

/** Reconcile the existing recovery intent against this binding. Only pending
 * input may be sent; a continuation never replays the original user message. */
export async function recoverTurn<Result>(
  runtime: Pick<LocalPiRuntime<unknown, Result>, "inspect">,
  turnId: string,
  actions: {
    /** Commands may already have had effects before a native user entry existed. */
    pendingInstruction?: string;
    sendPending(): Promise<void>;
    resume(instruction: string): Promise<void>;
    settled(result: Result): void;
  },
) {
  const evidence = runtime.inspect(turnId);
  switch (evidence.kind) {
    case "settled":
      return actions.settled(evidence.result);
    case "uncertain":
      throw new RecoveryUncertainError(evidence.reason);
    case "pending":
      if (!actions.pendingInstruction) return actions.sendPending();
      await actions.resume(actions.pendingInstruction);
      break;
    case "resume":
      await actions.resume(evidence.instruction);
      break;
  }
  const after = runtime.inspect(turnId);
  if (after.kind !== "settled")
    throw new RecoveryUncertainError(
      after.kind === "uncertain"
        ? after.reason
        : "Pi did not confirm a final response after recovery. Inspect the saved conversation before continuing.",
    );
  actions.settled(after.result);
}
