import type {
  AgentSession,
  AgentSessionEvent,
  PromptOptions,
} from "@earendil-works/pi-coding-agent";
import type { AgentRuntime } from "../../contracts/agent-runtime";
import { TurnCanceledError } from "../../services/pi/runtime/RuntimeTurnCompletion";
import type { PiTurnResult } from "../../contracts/pi/turn-result-data";
import {
  consumedInputAt,
  recoveryInputEntryType,
  restartDecision,
  restartResumePrompt,
} from "../../services/pi/runtime/restart-recovery";

/** Borrow the shipping session, including its extensions, queue and journal.
 * Never open a second writer or reissue a prompt on a failed transport. */
export function bindLocalPi(
  session: AgentSession,
  expandPromptTemplates: boolean,
): Extract<AgentRuntime<AgentSessionEvent, PiTurnResult>, { authority: "pi" }> {
  const manager = session.sessionManager;
  const hasConsumedInput = (turnId: string) => {
    const evidence = restartDecision(manager.getEntries(), turnId);
    return evidence.kind === "settled" || evidence.kind === "resume";
  };
  return {
    agentKind: "local",
    authority: "pi",
    sessionId: manager.getSessionId(),
    observe: (listener) => session.subscribe(listener),
    send({ text, images, delivery }, admitted, preparation) {
      const options: PromptOptions = { images, source: "interactive", expandPromptTemplates };
      if (delivery) options.streamingBehavior = delivery === "steer" ? "steer" : "followUp";
      // In Pi 1.10 "started" runs synchronously just before Agent.prompt.
      // Aborting there still appends the initial messages; throwing there skips
      // Pi's finally. Reject only that invocation inside Pi's run cleanup.
      options.preflightResult = (receipt) => {
        if (receipt === "started" && preparation?.aborted) {
          const agent = session.agent;
          const original = agent.prompt;
          const cancel = async () => {
            agent.prompt = original;
            throw new TurnCanceledError("Session was aborted before Pi admitted the prompt");
          };
          agent.prompt = cancel;
          // Never leave a replacement on the instance if Pi itself fails
          // between the synchronous receipt and the Agent call.
          queueMicrotask(() => {
            if (agent.prompt === cancel) agent.prompt = original;
          });
        }
        admitted?.(receipt);
      };
      return session.prompt(text, options);
    },
    enqueue: ({ text, images, delivery }) =>
      delivery === "steer" ? session.steer(text, images) : session.followUp(text, images),
    abort: () => session.abort(),
    recordConsumption(turnId, timestamp) {
      // Pi dispatches message_end synchronously just before the native append.
      // Existing readers verify the matching original before trusting this receipt.
      manager.appendCustomEntry(recoveryInputEntryType, {
        turnId,
        timestamp,
        consumedAt: Date.now(),
      });
    },
    consumedAt: (turnId) => consumedInputAt(manager.getEntries(), turnId),
    hasConsumedInput,
    inspect(turnId) {
      const decision = restartDecision(manager.getBranch(), turnId);
      if (decision.kind === "resume")
        return { kind: "resume", instruction: restartResumePrompt(decision.interruptedTools) };
      // An edit can move the active leaf. An original on another branch is
      // evidence against resending, not an answer on the current branch.
      if (
        decision.kind === "pending" &&
        restartDecision(manager.getEntries(), turnId).kind !== "pending"
      )
        return {
          kind: "uncertain",
          reason: "Pi recorded this input on another branch. It was not resent.",
        };
      return decision;
    },
    resume: (turnId, instruction) =>
      session.sendCustomMessage(
        {
          customType: "cake.restart-recovery",
          content: instruction,
          details: { turnId },
          display: false,
        },
        { triggerTurn: true, deliverAs: "followUp" },
      ),
  };
}
