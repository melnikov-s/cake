import {
  LiveDoc,
  defineDoc,
  type Conversation,
  type LiveState,
  type SubmissionId,
  type Tx,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";
import { holdDurableWaitingInputs } from "./durable-chat-queue";

const Pending = Schema.Struct({ taskId: Schema.Int, inputId: Schema.Int, runInputId: Schema.Int });
interface Pending extends Schema.Schema.Type<typeof Pending> {}

export const projectTurnRecoveryDocumentKind = "cake.project-turn-recovery";
export const ProjectTurnRecoveryDoc = defineDoc<{ imported: boolean; pending?: Pending }>({
  kind: projectTurnRecoveryDocumentKind,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ imported: false }),
  checkpointWhen: () => false,
});

type Live = Readonly<LiveState>;

function matches(run: { taskId: number; inputs: readonly number[] } | undefined, pending: Pending) {
  return run?.taskId === pending.taskId && run.inputs.includes(pending.runInputId);
}

/** Never offer an old failure after Stop, or after any other run has taken over. */
export function pausedProjectTurn(live: Live, pending: Pending | undefined) {
  const failure = live.runFailure;
  return pending &&
    !live.run &&
    failure &&
    matches(failure, pending) &&
    ["model_error", "interrupted", "restart_limit"].includes(failure.reason)
    ? pending
    : undefined;
}

export function blockedProjectTurn(live: Live, pending: Pending | undefined) {
  return (
    pausedProjectTurn(live, pending) ??
    (pending && matches(live.run, pending) ? pending : undefined)
  );
}

export async function projectTurnBlockingQueue(tx: Tx, root: Conversation) {
  const state = await tx.doc(ProjectTurnRecoveryDoc, root.id);
  return state.pending && blockedProjectTurn(await tx.doc(LiveDoc, root.id), state.pending);
}

export async function retryableProjectInput(tx: Tx, root: Conversation, pending: Pending) {
  // SAFETY: inputId is a persisted Pi submission ID, never a tool or RPC argument.
  const input = await tx.submission(pending.inputId as SubmissionId);
  return input?.conversationId === root.id &&
    input.type === "input" &&
    (input.status === "placed" || (input.status === "unanswered" && input.reason !== "aborted")) &&
    input.entry !== undefined
    ? input
    : undefined;
}
