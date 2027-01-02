import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { UiPart } from "../../../contracts/conversations/session-contract";
import { projectRetryNotice } from "./cake-session-runtime-event-projection";
import { ResponseRetryController } from "./response-retry";
import {
  TURN_RECOVERY_MAX_AUTO_CONTINUATIONS,
  TURN_RECOVERY_NOTICE_PART_ID,
  classifyTurnFailure,
  turnRecoveryMessageType,
  turnRecoveryPrompt,
} from "./turn-recovery";

export interface CakeSessionRuntimeRecovery {
  readonly transientParts: () => UiPart[];
  readonly withResponseRetries: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly cancelResponseRetries: () => void;
  readonly onUserInput: () => void;
  readonly onAbort: () => void;
  /**
   * Decides, as a run settles, whether its silent failure will be continued. The inputs of the
   * run then stay open, because the continuation answers them.
   */
  readonly holdForContinuation: () => boolean;
  /** Until the continuation starts, or something takes its place. */
  readonly awaitsContinuation: () => boolean;
  readonly handleSettledTurn: () => Promise<void>;
  readonly dispose: () => void;
}

export function createCakeSessionRuntimeRecovery(input: {
  readonly session: AgentSession;
  readonly retryEnabled: () => boolean;
  readonly isDisposed: () => boolean;
  readonly emitPart: (part: UiPart) => void;
  readonly removePart: (partId: string) => void;
  readonly onAnswer?: (message: AssistantMessage) => void;
}): CakeSessionRuntimeRecovery {
  const { session } = input;
  let responseRetryTurnDepth = 0;
  let userAbortRequested = false;
  let turnRecoveryContinuations = 0;
  let awaitsContinuation = false;
  let failureDetail: string | undefined;

  const responseRetries = new ResponseRetryController({
    enabled: () => responseRetryTurnDepth > 0 && input.retryEnabled(),
    onRetry: (event) => input.emitPart(projectRetryNotice(event)),
    onFinished: () => input.removePart("active-retry"),
    ...(input.onAnswer ? { onAnswer: input.onAnswer } : null),
  });
  session.agent.streamFunction = responseRetries.wrap(session.agent.streamFunction);

  const removeRecoveryNotice = () => {
    failureDetail = undefined;
    input.removePart(TURN_RECOVERY_NOTICE_PART_ID);
  };

  const recoveryFailureNotice = (detail: string): Extract<UiPart, { kind: "notice" }> => ({
    id: TURN_RECOVERY_NOTICE_PART_ID,
    kind: "notice",
    tone: "error",
    title: "Response could not be completed",
    detail: `${detail} Automatic recovery stopped. Send another message to retry manually.`,
  });

  const emitRecoveryFailure = (detail: string) => {
    failureDetail = detail;
    input.emitPart(recoveryFailureNotice(detail));
  };

  const withResponseRetries = async <T>(operation: () => Promise<T>): Promise<T> => {
    responseRetryTurnDepth += 1;
    try {
      return await operation();
    } finally {
      responseRetryTurnDepth -= 1;
    }
  };

  const continueTurnHidden = async (content: string) => {
    try {
      await withResponseRetries(() =>
        session.sendCustomMessage(
          {
            customType: turnRecoveryMessageType,
            content,
            display: false,
          },
          { triggerTurn: true, deliverAs: "followUp" },
        ),
      );
      return true;
    } catch (error) {
      if (!input.isDisposed())
        emitRecoveryFailure(error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  const currentFailure = () => {
    const last = session.messages.at(-1);
    return classifyTurnFailure(last?.role === "assistant" ? last : undefined, userAbortRequested);
  };
  const mayContinue = () =>
    input.retryEnabled() && turnRecoveryContinuations < TURN_RECOVERY_MAX_AUTO_CONTINUATIONS;

  return {
    transientParts: () => (failureDetail ? [recoveryFailureNotice(failureDetail)] : []),
    withResponseRetries,
    cancelResponseRetries: () => responseRetries.cancel(),
    onUserInput() {
      userAbortRequested = false;
      turnRecoveryContinuations = 0;
      removeRecoveryNotice();
    },
    onAbort() {
      userAbortRequested = true;
      turnRecoveryContinuations = 0;
      awaitsContinuation = false;
      removeRecoveryNotice();
    },
    holdForContinuation() {
      awaitsContinuation = mayContinue() && currentFailure() !== undefined;
      return awaitsContinuation;
    },
    awaitsContinuation: () => awaitsContinuation,
    async handleSettledTurn() {
      // A user prompt or another run may have started while the settled snapshot
      // was being assembled. It supersedes recovery of the previous turn.
      const continues = awaitsContinuation;
      awaitsContinuation = false;
      if (input.isDisposed() || session.isStreaming) return;
      const failure = currentFailure();
      if (!failure) {
        if (turnRecoveryContinuations > 0) {
          turnRecoveryContinuations = 0;
          removeRecoveryNotice();
        }
        return;
      }
      if (!mayContinue()) {
        emitRecoveryFailure(failure.detail);
        return;
      }
      // The run has settled for good, e.g. because the user stopped it.
      if (!continues) return;
      turnRecoveryContinuations += 1;
      await continueTurnHidden(turnRecoveryPrompt(failure.kind));
    },
    dispose() {
      responseRetries.cancel();
    },
  };
}
