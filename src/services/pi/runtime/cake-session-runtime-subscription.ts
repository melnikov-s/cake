import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import type { CakeSessionRuntimeOptions } from "./cake-session-runtime";
import type { CakeSessionRuntimeTurnController } from "./cake-session-runtime-turn-controller";
import type { CakeSessionRuntimeContinuations } from "./cake-session-runtime-continuations";
import type { RuntimeEventProjection } from "./cake-session-runtime-event-projection";
import { isCanceledAssistantRequest, type AbortPresentation } from "./message-projection";
import { internalInputEntryType } from "./internal-input-projection";
import { createTurnResultCapture } from "./turn-result-capture";
import { reportSlowCakeToolExecution } from "../../agent/runtime/cake-tool-timing";
import {
  turnHandoffEntryType,
  turnStopEntryType,
  userMessagePresentationEntryType,
} from "./session-projection";
import { visibleTaskAttributionContent } from "./task-attribution-presentation";
import { withoutVoiceMarkers } from "../../integrations/voice-guidance";
import { textFromContent } from "./tool-projection";
import { recoveryInputEntryType } from "./restart-recovery";
import type { installPiTranscriptTopics } from "./pi-transcript-topics";

/** One Pi listener and its consumption bookkeeping, owned and disposed by the runtime. */
export function createCakeSessionRuntimeSubscription(input: {
  options: CakeSessionRuntimeOptions;
  session: AgentSession;
  turnController: CakeSessionRuntimeTurnController;
  projection: RuntimeEventProjection;
  continuations: CakeSessionRuntimeContinuations;
  topics?: ReturnType<typeof installPiTranscriptTopics>;
  isDisposed(): boolean;
  abortPresentation(): AbortPresentation;
  emitSnapshotInBackground(): void;
}) {
  const {
    options,
    session,
    turnController,
    projection,
    continuations,
    abortPresentation,
    emitSnapshotInBackground,
  } = input;
  const cakeSessionId = session.sessionManager.getSessionId();
  let initialTranscriptPublished = !options.newSession;
  let automaticTitleForNextMessage = true;
  const captureTurnResult = createTurnResultCapture(
    () => turnController.executingTurnIds(),
    (turnId, result) => options.onTurnResult?.(turnId, result),
    (message) =>
      session.sessionManager
        .getBranch()
        .findLast((entry) => entry.type === "message" && entry.message === message)?.id,
    () => session.model,
  );
  // Pi calls listeners immediately before appending. Resolve the exact original after
  // that append, not a projected streaming part or a replayed history snapshot.
  let dialogueTurnId: string | undefined;
  const unsubscribe = session.subscribe((event) => {
    if (input.isDisposed()) return;
    captureTurnResult(event);
    if (event.type === "tool_execution_end") reportSlowCakeToolExecution(event);
    if (
      event.type === "message_end" &&
      event.message.role === "assistant" &&
      (event.message.stopReason === "aborted" || event.message.stopReason === "error")
    ) {
      const presentation = abortPresentation();
      // A Stop during a tool can end as a Pi request error. Record attribution only
      // for cancellation, never an unrelated error that happened to race with Stop.
      if (presentation.kind === "handoff")
        session.sessionManager.appendCustomEntry(turnHandoffEntryType, {
          timestamp: event.message.timestamp,
        });
      else if (
        presentation.kind === "stopped" &&
        isCanceledAssistantRequest(event.message.stopReason, event.message.errorMessage)
      )
        session.sessionManager.appendCustomEntry(turnStopEntryType, {
          timestamp: event.message.timestamp,
          stop: presentation.stop,
        });
    }
    if (event.type === "queue_update") turnController.queueChanged();
    projection.projectEvent(event);
    if (event.type === "session_info_changed" && event.name)
      void options.sessionTitleChanged?.(cakeSessionId, event.name).catch(() => undefined);
    if (event.type === "compaction_end") {
      if (!event.aborted && !event.errorMessage) emitSnapshotInBackground();
      turnController.compactionEnded(event.willRetry);
    }
    if (
      !initialTranscriptPublished &&
      event.type === "message_end" &&
      (event.message.role === "user" || event.message.role === "assistant")
    ) {
      // Pi notifies public listeners before synchronously appending the message.
      // Do not release catalog publication from inside that pre-persistence event.
      queueMicrotask(() => {
        if (input.isDisposed() || initialTranscriptPublished || !session.sessionFile) return;
        if (!existsSync(session.sessionFile)) return;
        initialTranscriptPublished = true;
        options.onInitialTranscriptPersisted?.();
      });
    }
    let origin: ReturnType<typeof turnController.internalInput>;
    if (event.type === "message_end" && event.message.role === "user") {
      const content = textFromContent(event.message.content);
      const internal = turnController.internalInput(content);
      origin = internal;
      if (internal)
        session.sessionManager.appendCustomEntry(internalInputEntryType, {
          timestamp: event.message.timestamp,
          origin: internal,
        });
      const consumedTurnId = turnController.consumeUserMessage(content);
      dialogueTurnId = consumedTurnId;
      if (consumedTurnId && !options.ephemeral)
        session.sessionManager.appendCustomEntry(recoveryInputEntryType, {
          turnId: consumedTurnId,
          timestamp: event.message.timestamp,
          // Queue timestamps describe admission; this callback is Pi agent-loop consumption.
          consumedAt: Date.now(),
        });
      const presentation = projection.consumeUserPresentation(content);
      if (consumedTurnId || presentation) input.topics?.consume(event.message, internal);
      if (presentation?.renderUserMessageAsMarkdown)
        queueMicrotask(() => {
          if (input.isDisposed()) return;
          const target = session.sessionManager
            .getEntries()
            .findLast((entry) => entry.type === "message" && entry.message === event.message);
          if (!target) return;
          session.sessionManager.appendCustomEntry(userMessagePresentationEntryType, {
            targetId: target.id,
            renderAs: "markdown",
          });
          emitSnapshotInBackground();
        });
      const automaticTitle = automaticTitleForNextMessage;
      automaticTitleForNextMessage = true;
      if (!options.auxiliary && !internal)
        void continuations.initializeSessionFromFirstMessage(
          textFromContent(event.message.content),
          automaticTitle,
        );
    }
    if (event.type === "message_end" && options.onDialogue) {
      const message = event.message;
      if (message.role === "user" || message.role === "assistant") {
        const turnId = dialogueTurnId ?? turnController.executingTurnIds().at(-1);
        const internal = origin;
        queueMicrotask(() => {
          const manager = session.sessionManager;
          let entry = manager.getLeafEntry();
          while (entry?.type === "custom" && entry.parentId)
            entry = manager.getEntry(entry.parentId);
          if (entry?.type !== "message" || entry.message !== message) return;
          const title = manager.getSessionName();
          const text =
            message.role === "assistant"
              ? withoutVoiceMarkers(
                  textFromContent(
                    visibleTaskAttributionContent(
                      message.content,
                      message.stopReason === "aborted" || message.stopReason === "error",
                    ),
                  ),
                )
              : textFromContent(message.content);
          options.onDialogue?.({
            integration: "pi",
            ...(title ? { title } : null),
            entries: [
              {
                id: entry.id,
                timestamp: message.timestamp,
                role: message.role,
                text,
                ...(internal ? { internal } : null),
                ...(turnId ? { turnId } : null),
                ...(message.role === "assistant" && message.stopReason === "toolUse"
                  ? { interim: true }
                  : null),
              },
            ],
          });
        });
      }
    }
    if (event.type === "agent_settled") {
      dialogueTurnId = undefined;
      input.topics?.settled();
    }
    if (event.type === "agent_settled" && !turnController.cancellationPending()) {
      turnController.settleTurn();
      void continuations.finishSettledTurn();
    }
  });

  return {
    setAutomaticTitle(enabled: boolean) {
      automaticTitleForNextMessage = enabled;
    },
    dispose: unsubscribe,
  };
}
