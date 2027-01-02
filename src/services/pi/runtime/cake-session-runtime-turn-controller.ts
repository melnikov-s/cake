import type { NativePendingMessages } from "./cake-session-runtime";
import { randomUUID } from "node:crypto";
import { parseScheduledMessage } from "../../../contracts/conversations/scheduled-message-envelope";
import type { InternalInput } from "../../../contracts/conversations/internal-input";
import { commandErrorNoticeId } from "../../../contracts/conversations/conversation-notice";
import { splitContextReminders } from "./session-context-reminders";
import { isAutomaticInput } from "./internal-input-projection";
import type {
  ConversationResponseMode,
  ResponseStyle,
} from "../../../contracts/conversations/response-mode-reminders";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Attachment, UiPart } from "../../../contracts/conversations/session-contract";
import type { ProjectSessionPresentationMode } from "../../../contracts/project-sessions/project-session-presentation";
import { parseBuiltinCommand } from "../../../contracts/conversations/session-contract";
import { parseCrossSessionMessage } from "../../../contracts/conversations/cross-session-message";
import type {
  PiPendingMessageReorder,
  PiPendingMessages,
} from "../../../contracts/conversations/pending-message-data";
import { RuntimeTurnCompletion, TurnCanceledError } from "./RuntimeTurnCompletion";
import { stripPresentationModeReminder } from "../../../contracts/conversations/presentation-mode-reminders";
import { stripResponseModeReminder } from "../../../contracts/conversations/response-mode-reminders";
import { restorePictures, unseenPictures } from "./context-pictures";
import { hasOptionalImages } from "./user-message-transport";
import { locateQueuedMessage, queuedMessageIds } from "./queued-message-projection";
import { shellCommandPart } from "./tool-projection";
import {
  turnInputContent,
  projectPendingInputParts,
  restoreVoiceGuidance,
  type QueuedInputPayload,
} from "./turn-input-presentation";

import type { IdleCompactionResult } from "../../../contracts/project-sessions/session-compaction";
import type { RuntimeRecoveryInput } from "../../storage/RuntimeRecoveryStorage";

interface TurnRecoveryHooks {
  readonly onUserInput: () => void;
  readonly onAbort: () => void;
  /** The run has ended, but the turn goes on in a continuation that has yet to start. */
  readonly awaitsContinuation: () => boolean;
}

export interface CakeSessionRuntimeTurnController {
  readonly compactionQueuedMessages: () => readonly string[];
  readonly queuedParts: () => UiPart[];
  readonly queuePaused: () => boolean;
  readonly setQueuePaused: (paused: boolean) => Promise<void>;
  readonly queueChanged: () => void;
  readonly reserveResolutionQueue: () => {
    readonly inputs: readonly RuntimeRecoveryInput[];
    readonly release: () => void;
  };
  readonly handoffActive: () => boolean;
  readonly idleCompactionActive: () => boolean;
  readonly toolPruningActive: () => boolean;
  readonly cancellationPending: () => boolean;
  readonly writing: () => boolean;
  readonly waitForStop: () => Promise<void>;
  readonly bashParts: () => UiPart[];
  readonly withToolPruning: <T>(compact: () => Promise<T>) => Promise<T>;
  readonly pendingRecoveryInputs: () => ReadonlyArray<{
    turnId: string;
    delivery: "steer" | "follow-up";
    text: string;
    internal?: InternalInput;
  }>;
  readonly executingTurnIds: () => ReadonlyArray<string>;
  readonly prompt: (
    text: string,
    delivery: "prompt" | "steer" | "follow-up",
    attachments: Attachment[],
    renderUserMessageAsMarkdown?: boolean,
    turnId?: string,
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
    internal?: InternalInput,
    skipPausedQueue?: boolean,
    /** The model gets the text as it is, also when it looks like a command. */
    asText?: boolean,
  ) => Promise<void>;
  /** Rewinds to before the last user message, so a new prompt replaces it. */
  readonly beginEdit: (entryId: string, attachments: Attachment[]) => Promise<void>;
  readonly compact: (instructions?: string) => Promise<void>;
  readonly compactIfIdle: (instructions?: string) => Promise<IdleCompactionResult>;
  readonly toolPruneIfIdle: (compact: () => Promise<void>) => Promise<IdleCompactionResult>;
  readonly queueCommand: (
    command: string,
    onSettled?: () => void,
  ) => Promise<{ itemId: string; status: "queued" }>;
  readonly listQueuedMessages: () => Promise<{ steering: string[]; followUp: string[] }>;
  readonly pendingMessages: (includeTransport?: boolean) => Promise<NativePendingMessages>;
  readonly reorderPendingMessage: (input: PiPendingMessageReorder) => Promise<PiPendingMessages>;
  readonly clearQueue: () => Promise<{ steering: string[]; followUp: string[] }>;
  readonly cancelSteering: () => Promise<{ steering: string[]; followUp: string[] }>;
  readonly updateQueuedMessage: (
    partId: string,
    text: string,
  ) => Promise<{ steering: string[]; followUp: string[] }>;
  readonly removeQueuedMessage: (
    partId: string,
  ) => Promise<{ steering: string[]; followUp: string[] }>;
  readonly steerQueuedMessage: (
    partId: string,
  ) => Promise<{ steering: string[]; followUp: string[] }>;
  readonly sendQueuedMessageNow: (partId?: string) => Promise<{
    queued: { steering: string[]; followUp: string[] };
    abortedTurnIds: string[];
  }>;
  readonly internalInput: (content: string) => InternalInput | undefined;
  /** The input that a user message starting now came from, which `consumeUserMessage` then takes. */
  readonly nextUserTurnId: (content: string) => string | undefined;
  readonly consumeUserMessage: (content: string) => string | undefined;
  readonly cancelScheduledInput: (turnId: string) => Promise<void>;
  readonly resume: (turnId: string, content: string) => Promise<void>;
  readonly restorePending: (input: {
    turnId: string;
    text: string;
    attachments: Attachment[];
    markdown: boolean;
    internal?: InternalInput;
    presentationMode?: ProjectSessionPresentationMode;
    responseMode?: ConversationResponseMode;
  }) => Promise<void>;
  /** Undefined unless a run goes on that could stop between two steps. */
  readonly stopsAfterStep: () => boolean | undefined;
  readonly stopAfterStep: (stop: boolean) => Promise<void>;
  /** Whether the user has asked for that, until the turn settles. */
  readonly stopRequested: () => boolean;
  /** Called when a response and all its tools are saved. True ends the run there. Pi can still
   * retry a `failed` response, but goes on with nothing else. */
  readonly endStep: (step: "tools" | "answer" | "failed") => boolean;
  /** Whether the user had asked for that when this turn ended. Tells it once. */
  readonly takeStoppedAfterStep: (turnId: string) => boolean;
  readonly settleTurn: () => void;
  readonly compactionEnded: (willRetry: boolean) => void;
  readonly abort: () => Promise<void>;
  readonly dispose: () => void;
}

export function createCakeSessionRuntimeTurnController(input: {
  readonly session: AgentSession;
  readonly isDisposed: () => boolean;
  /** False for external automation: every input is literal text, including command prefixes. */
  readonly allowInputCommands: boolean;
  /** Whether the agent has subagents, so that voice mode tells it to use them. */
  readonly delegates?: () => boolean;
  /** How the session's instructions ask for replies, if not with text. */
  readonly instructed?: ResponseStyle;
  readonly beforeIdleTurn: (signal: AbortSignal) => Promise<void>;
  readonly withResponseRetries: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly cancelResponseRetries: () => void;
  readonly recovery: TurnRecoveryHooks;
  readonly deliverTrackedUserMessage: (
    content: string,
    renderUserMessageAsMarkdown: boolean,
    deliver: () => Promise<void>,
  ) => Promise<void>;
  readonly syncQueuedParts: () => void;
  readonly emitPart: (part: UiPart) => void;
  readonly emitSnapshot: () => Promise<void>;
  readonly emitSnapshotInBackground: () => void;
  readonly executeQueuedCommand?: (command: string, signal: AbortSignal) => Promise<void>;
  readonly reportQueuedCommandError?: (command: string, error: unknown) => void;
  readonly onTurnStarted?: () => void;
  readonly onAbortRequested?: () => void;
  readonly onAbortSignaled?: () => void;
  readonly onAbortSettled?: (error?: unknown) => void;
}): CakeSessionRuntimeTurnController {
  const { session } = input;
  const canceledScheduledInputs = new Set<string>();
  const assertScheduledInput = (turnId?: string) => {
    if (turnId && canceledScheduledInputs.has(turnId))
      throw new TurnCanceledError("Scheduled input was canceled");
  };
  const imageProblem = (attachments: readonly Attachment[]) => {
    const count = attachments.filter((item) => item.kind === "image").length;
    if (!count) return undefined;
    if (session.settingsManager.getBlockImages() || !session.model?.input.includes("image"))
      return "This session cannot accept images. Select an image-capable model and enable images before sending.";
    const maximum = session.model.inputLimits?.images?.maxPerMessage;
    if (maximum !== undefined && count > maximum)
      return `This model accepts at most ${maximum} images per message`;
    return undefined;
  };
  const assertImageSupport = (attachments: readonly Attachment[]) => {
    const problem = imageProblem(attachments);
    if (problem && !hasOptionalImages(attachments)) throw new Error(problem);
  };
  /** Looked up when a message goes out, because compaction can drop pictures while it waits. */
  const imagesFor = (attachments: Attachment[]) =>
    imageProblem(attachments) ? [] : unseenPictures(session.sessionManager, attachments);
  const turnCompletions = new RuntimeTurnCompletion();
  const commandCompletions = new RuntimeTurnCompletion();
  type QueueLane = "steering" | "follow-up";
  /** `direct` input was sent past a paused queue, which doesn’t hold it. */
  type TrackedQueueItem = QueuedInputPayload & { direct?: true };
  interface TrackedQueue {
    steering: TrackedQueueItem[];
    "follow-up": TrackedQueueItem[];
  }
  let trackedQueue: TrackedQueue = {
    steering: [],
    "follow-up": [],
  };
  let compactionQueue: {
    itemId: string;
    turnId?: string;
    text: string;
    content: string;
    attachments: Attachment[];
    delivery: "steer" | "follow-up";
    renderUserMessageAsMarkdown: boolean;
    presentationMode?: ProjectSessionPresentationMode;
    command?: string;
    direct?: true;
  }[] = [];
  let flushingHeldQueue = false;
  let queuePaused = false;
  // A paused queue drains at response boundaries once it is resumed.
  let drainBetweenResponses = false;
  const claimedInputs: TrackedQueueItem[] = [];
  // A Pi input hook can be awaiting when Pause inspects the display queue.
  const preparingNativeInputs = new Map<TrackedQueueItem, QueueLane>();
  let restoringRun = false;
  // A stop or a restart holds what waits, like a pause.
  let pausedAfterRestart = false;
  let stopRequested = false;
  // The step has ended the run, and Pi is winding it down.
  let stepEnded: PromiseWithResolvers<void> | undefined;
  let endedBeforeAnswer = false;
  const stoppedAfterStep = new Set<string>();
  let commandRunning = false;
  let queuedCommand: Promise<void> | undefined;
  let promptOperations = 0;
  let idleCompactionActive = false;
  let toolPruningActive = false;
  const isCompacting = () => session.isCompacting || toolPruningActive;
  let rebuildingQueue = false;
  let handingOff = false;
  let abortGeneration = 0;
  let preparation = new AbortController();
  // Pi's abort signals synchronously but joins provider/tool cleanup asynchronously.
  // Keep that join out of Stop's acknowledgment, without reusing Pi before it ends.
  let abortCleanup: Promise<void> | undefined;
  let bashCompletion: Promise<unknown> | undefined;
  let bashPart: Extract<UiPart, { kind: "command" }> | undefined;
  let queueGeneration = 0;
  let steeringWaiters: Array<() => void> = [];

  const waiting = () =>
    [...trackedQueue.steering, ...trackedQueue["follow-up"], ...compactionQueue].some(
      (item) => !item.direct,
    );
  const isPaused = () => queuePaused || (pausedAfterRestart && waiting());
  /** A pause ends with the last message that it holds: an empty queue has nothing to resume. */
  const syncQueuedParts = () => {
    if (queuePaused && !waiting()) {
      queuePaused = false;
      if (compactionQueue.length === 0) drainBetweenResponses = false;
      input.emitSnapshotInBackground();
    }
    input.syncQueuedParts();
  };

  const notifySteeringQueued = () => {
    const waiters = steeringWaiters;
    steeringWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const waitForSteering = () =>
    new Promise<void>((resolve) => {
      steeringWaiters.push(resolve);
    });

  const assertActive = () => {
    if (input.isDisposed()) throw new Error("The Cake runtime has been disposed");
  };

  const assertNotAborted = (generation: number) => {
    assertActive();
    if (generation !== abortGeneration) throw new TurnCanceledError("Session was aborted");
  };

  const runCompact = async (instructions?: string, generation?: number) => {
    assertActive();
    if (!session.isStreaming) {
      await input.beforeIdleTurn(preparation.signal);
      if (generation !== undefined) assertNotAborted(generation);
    }
    await session.compact(instructions || undefined);
    await input.emitSnapshot();
  };

  const contentForPresentation = (
    text: string,
    attachments: Attachment[],
    delivery: "prompt" | "steer" | "follow-up",
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
    internal?: InternalInput,
    priority?: boolean,
  ) =>
    turnInputContent({
      session,
      heldInputs: priority ? [] : compactionQueue,
      busy: isCompacting() || commandRunning,
      internalInput: (content) => turnCompletions.internalInput(content),
      text,
      attachments,
      delivery,
      presentationMode,
      responseMode,
      internal,
      delegates: input.delegates?.(),
      ...(input.instructed ? { instructed: input.instructed } : null),
    });

  const promptOptions = {
    source: "interactive",
    expandPromptTemplates: input.allowInputCommands,
  } as const;

  // Delivers messages that were submitted while compaction held the session.
  // Pi's prompt operation atomically starts an idle session or applies the
  // requested queue policy if a run is active.
  let resolutionReserved = false;
  let flushAfterResolutionReservation = false;
  const flushCompactionQueue = async () => {
    if (resolutionReserved) {
      flushAfterResolutionReservation = true;
      return;
    }
    const direct = compactionQueue.some((item) => item.direct);
    if (
      input.isDisposed() ||
      handingOff ||
      (!direct &&
        (pausedAfterRestart ||
          queuePaused ||
          (drainBetweenResponses && session.isStreaming) ||
          (session.isStreaming && compactionQueue.some((item) => item.command)))) ||
      abortCleanup !== undefined ||
      stepEnded !== undefined ||
      isCompacting() ||
      flushingHeldQueue ||
      commandRunning ||
      compactionQueue.length === 0
    )
      return;
    flushingHeldQueue = true;
    const generation = queueGeneration;
    try {
      while (!input.isDisposed() && generation === queueGeneration) {
        const directIndex = compactionQueue.findIndex((item) => item.direct);
        if (
          directIndex < 0 &&
          (queuePaused || pausedAfterRestart || (drainBetweenResponses && session.isStreaming))
        )
          break;
        const steeringIndex = compactionQueue.findIndex((item) => item.delivery === "steer");
        const [item] = compactionQueue.splice(
          directIndex >= 0 ? directIndex : Math.max(0, steeringIndex),
          1,
        );
        if (!item) break;
        syncQueuedParts();
        try {
          if (drainBetweenResponses) input.onTurnStarted?.();
          if (item.command) {
            if (!input.executeQueuedCommand) throw new Error("Queued commands are unavailable");
            commandRunning = true;
            commandCompletions.consume(item.itemId);
            try {
              queuedCommand = input.executeQueuedCommand(item.command, preparation.signal);
              await queuedCommand;
            } finally {
              queuedCommand = undefined;
              commandRunning = false;
            }
            commandCompletions.finishHandledInput(item.itemId);
            continue;
          }
          const delivery = item.delivery === "steer" ? "steer" : "follow-up";
          const content = item.content;
          assertImageSupport(item.attachments);
          const images = imagesFor(item.attachments);
          const lane = item.delivery === "steer" ? "steering" : "follow-up";
          trackedQueue[lane].push({
            itemId: item.itemId,
            ...(item.turnId ? { turnId: item.turnId } : null),
            text: item.text,
            content,
            attachments: item.attachments,
            renderUserMessageAsMarkdown: item.renderUserMessageAsMarkdown,
            ...(item.direct ? { direct: true } : null),
          });
          await input.deliverTrackedUserMessage(content, item.renderUserMessageAsMarkdown, () =>
            input.withResponseRetries(() => {
              assertScheduledInput(item.turnId);
              return session.prompt(content, {
                images,
                ...promptOptions,
                streamingBehavior: delivery === "steer" ? "steer" : "followUp",
              });
            }),
          );
          reconcileQueue();
          if (
            item.turnId &&
            !input.recovery.awaitsContinuation() &&
            !session.isStreaming &&
            !isCompacting() &&
            session.getSteeringMessages().length === 0 &&
            session.getFollowUpMessages().length === 0
          )
            turnCompletions.finishHandledInput(item.turnId);
        } catch (error) {
          // This flush is detached from the accepted-turn runner. Settle a failed
          // delivery explicitly rather than leaving its correlation alive forever.
          if (item.command) commandCompletions.failHandledInput(item.itemId, error);
          if (!input.isDisposed() && generation === queueGeneration) {
            if (item.turnId) turnCompletions.failHandledInput(item.turnId, error);
            if (item.command) input.reportQueuedCommandError?.(item.command, error);
            if (item.command)
              input.emitPart({
                kind: "notice",
                id: commandErrorNoticeId(item.itemId),
                tone: "error",
                title: "Queued command failed",
                detail: `${item.command}: ${error instanceof Error ? error.message : String(error)}`,
              });
          }
        }
      }
    } finally {
      flushingHeldQueue = false;
      if (!queuePaused && compactionQueue.length === 0) drainBetweenResponses = false;
      input.emitSnapshotInBackground();
    }
  };

  const prompt = async (
    admitted: () => void,
    text: string,
    delivery: "prompt" | "steer" | "follow-up",
    attachments: Attachment[],
    renderUserMessageAsMarkdown = false,
    turnId?: string,
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
    internal?: InternalInput,
    skipPausedQueue?: boolean,
    asText = false,
  ) => {
    assertActive();
    assertScheduledInput(turnId);
    assertImageSupport(attachments);
    const generation = abortGeneration;
    if (abortCleanup || stepEnded) {
      await (abortCleanup ?? stepEnded?.promise);
      assertNotAborted(generation);
    }
    input.onTurnStarted?.();
    input.recovery.onUserInput();
    if (skipPausedQueue && pausedAfterRestart && !queuePaused && waiting()) await holdFollowUps();
    // Only a person's input resumes work held after a restart; sender and Cake inputs wait.
    else if (
      !parseCrossSessionMessage(text) &&
      !parseScheduledMessage(text) &&
      !isAutomaticInput(internal)
    )
      pausedAfterRestart = false;
    const runsCommands = input.allowInputCommands && !asText;
    const builtin = runsCommands ? parseBuiltinCommand(text) : undefined;
    if (builtin?.name === "compact") {
      await runCompact(builtin.args || undefined, generation);
      return;
    }
    const shellPrefix = text.startsWith("!!") ? "!!" : text.startsWith("!") ? "!" : undefined;
    const shellCommand = shellPrefix ? text.slice(shellPrefix.length).trim() : "";
    if (runsCommands && shellPrefix && attachments.length === 0) {
      if (!shellCommand) return;
      const partId = `bash-${randomUUID()}`;
      const excludeFromContext = shellPrefix === "!!";
      let output = "";
      const project = (state: "running" | "success" | "error") => {
        bashPart = shellCommandPart({
          id: partId,
          command: shellCommand,
          output: output.slice(-500_000),
          excludeFromContext,
          state,
        });
        input.emitPart(bashPart);
      };
      project("running");
      const execution = session.executeBash(
        shellCommand,
        (chunk) => {
          if (generation !== abortGeneration) return;
          output += chunk;
          project("running");
        },
        { excludeFromContext, id: partId },
      );
      bashCompletion = execution;
      try {
        const result = await execution;
        assertNotAborted(generation);
        project(result.exitCode === 0 && !result.cancelled ? "success" : "error");
        await input.emitSnapshot();
      } finally {
        if (bashCompletion === execution) {
          bashCompletion = undefined;
          bashPart = undefined;
        }
      }
      return;
    }
    if (!session.isStreaming) {
      await input.beforeIdleTurn(preparation.signal);
      assertNotAborted(generation);
    }
    assertScheduledInput(turnId);
    // Anything that waits stays where it is. This steers, or starts the next turn.
    const direct = queuePaused && skipPausedQueue === true;
    if (direct) delivery = "steer";
    const content = contentForPresentation(
      text,
      attachments,
      direct && !session.isStreaming ? "prompt" : delivery,
      presentationMode,
      responseMode,
      internal,
      direct,
    );
    const completion = turnId ? turnCompletions.track(turnId, content, true, internal) : undefined;
    try {
      if (
        (!direct && (isPaused() || drainBetweenResponses)) ||
        isCompacting() ||
        commandRunning ||
        (direct && flushingHeldQueue && !session.isStreaming) ||
        ((flushingHeldQueue || compactionQueue.length > 0) && delivery !== "steer")
      ) {
        const item = {
          itemId: randomUUID(),
          turnId,
          text,
          content,
          attachments,
          delivery: delivery === "steer" ? ("steer" as const) : ("follow-up" as const),
          renderUserMessageAsMarkdown,
          ...(presentationMode === undefined ? null : { presentationMode }),
          ...(direct ? { direct } : null),
        };
        compactionQueue.push(item);
        if (item.delivery === "steer") notifySteeringQueued();
        syncQueuedParts();
        void flushCompactionQueue();
        admitted();
        await completion;
        return;
      }
      const images = imagesFor(attachments);
      const wasStreaming = session.isStreaming;
      const lane = delivery === "steer" ? "steering" : "follow-up";
      const preparing = wasStreaming
        ? {
            itemId: randomUUID(),
            turnId,
            text,
            content,
            attachments: [...attachments],
            renderUserMessageAsMarkdown,
            ...(direct ? { direct } : null),
          }
        : undefined;
      if (preparing) {
        trackedQueue[lane].push(preparing);
        preparingNativeInputs.set(preparing, lane);
      }
      try {
        await input.deliverTrackedUserMessage(content, renderUserMessageAsMarkdown, () =>
          input.withResponseRetries(() => {
            assertScheduledInput(turnId);
            return session.prompt(content, {
              images,
              ...promptOptions,
              ...(delivery === "steer"
                ? { streamingBehavior: "steer" as const }
                : { streamingBehavior: "followUp" as const }),
            });
          }),
        );
      } finally {
        if (preparing) preparingNativeInputs.delete(preparing);
      }
      if (wasStreaming) {
        if (lane === "steering") notifySteeringQueued();
        syncQueuedParts();
      }
      // Pi extensions may handle input without creating a user message or run.
      if (
        turnId &&
        !input.recovery.awaitsContinuation() &&
        !compactionQueue.some((item) => item.turnId === turnId) &&
        !claimedInputs.some((item) => item.turnId === turnId) &&
        !session.isStreaming &&
        !isCompacting() &&
        session.getSteeringMessages().length === 0 &&
        session.getFollowUpMessages().length === 0
      )
        turnCompletions.finishHandledInput(turnId);
      admitted();
      await completion;
    } finally {
      if (turnId) turnCompletions.forget(turnId);
    }
  };

  const beginEdit = async (entryId: string, attachments: Attachment[]) => {
    assertActive();
    assertImageSupport(attachments);
    if (abortCleanup || session.isStreaming || isCompacting())
      throw new Error("Wait for the current response to finish before editing a message");
    const lastUserEntry = session.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "user");
    if (!lastUserEntry || lastUserEntry.id !== entryId)
      throw new Error("Only the last user message can be edited");
    const generation = abortGeneration;
    input.recovery.onUserInput();
    const result = await session.navigateTree(entryId, { summarize: false });
    if (result.cancelled) throw new Error("Message editing was cancelled");
    assertNotAborted(generation);
    await input.emitSnapshot();
    assertNotAborted(generation);
  };

  const reconcileQueue = () => {
    if (rebuildingQueue) return;
    const reconcile = (lane: QueueLane, visible: readonly string[]) => {
      const remaining = new Set(trackedQueue[lane]);
      for (const [item, target] of preparingNativeInputs) if (target === lane) remaining.add(item);
      return visible.map((content) => {
        for (const item of remaining) {
          if (item.content !== content) continue;
          remaining.delete(item);
          preparingNativeInputs.delete(item);
          return item;
        }
        return {
          itemId: randomUUID(),
          text: stripResponseModeReminder(stripPresentationModeReminder(content)),
          content,
          attachments: [],
          renderUserMessageAsMarkdown: false,
        };
      });
    };
    trackedQueue = {
      steering: reconcile("steering", session.getSteeringMessages()),
      "follow-up": reconcile("follow-up", session.getFollowUpMessages()),
    };
  };

  // Pi removes the first matching string at message_start, *before* the queue
  // projection runs. Reserve that exact turn for message_end, or reconciliation
  // will give its identity to the next equal row and consume that row twice.
  const claimRemoved = (lane: QueueLane, visible: readonly string[]) => {
    const previous = trackedQueue[lane].filter((item) => !preparingNativeInputs.has(item));
    if (previous.length !== visible.length + 1) return;
    let index = visible.length;
    while (index > 0 && previous[index]!.content === visible[index - 1]) index--;
    const claimed = previous[index]!;
    trackedQueue[lane].splice(trackedQueue[lane].indexOf(claimed), 1);
    claimedInputs.push(claimed);
  };

  const listQueuedMessages = async () => ({
    steering: [
      ...session.getSteeringMessages(),
      ...compactionQueue
        .filter((message) => message.delivery === "steer")
        .map((message) => message.text),
    ],
    followUp: [
      ...session.getFollowUpMessages(),
      ...compactionQueue
        .filter((message) => message.delivery === "follow-up")
        .map((message) => message.text),
    ],
  });

  const pendingMessages = async (includeTransport = false): Promise<NativePendingMessages> => {
    reconcileQueue();
    const laneItems = (lane: QueueLane) => {
      const delivery = lane === "steering" ? "steer" : "follow-up";
      const queuedIds = queuedMessageIds(
        lane === "steering" ? "queued-steering" : "queued-follow-up",
        lane === "steering" ? "steering" : "queued",
        [
          ...(lane === "steering" ? session.getSteeringMessages() : session.getFollowUpMessages()),
          ...compactionQueue
            .filter((item) => item.delivery === delivery)
            .map((item) => item.content),
        ],
      );
      return [
        ...trackedQueue[lane].map((item, index) => ({
          itemId: item.itemId,
          turnId: item.turnId,
          partId: queuedIds[index],
          state: "queued" as const,
          content: item.content,
        })),
        ...compactionQueue
          .filter((item) => item.delivery === delivery)
          .map((item, index) => ({
            itemId: item.itemId,
            turnId: item.turnId,
            partId: queuedIds[trackedQueue[lane].length + index],
            state: item.command ? ("command-queued" as const) : ("compaction-held" as const),
            content: item.text,
          })),
      ].map((item, index) => {
        const visibleContent = stripResponseModeReminder(
          stripPresentationModeReminder(item.content),
        );
        const parsed = parseCrossSessionMessage(visibleContent);
        const internal = item.turnId ? turnCompletions.internalInputById(item.turnId) : undefined;
        return {
          itemId: item.itemId,
          ...(includeTransport ? { inputId: item.turnId, queueText: item.content } : null),
          ...(parseScheduledMessage(visibleContent) && item.turnId
            ? { turnId: item.turnId }
            : null),
          ...(item.partId ? { partId: item.partId } : null),
          state: item.state,
          lane,
          position: index + 1,
          // A person's queued words, never the Cake context carried with them.
          text:
            internal?._tag === "UserWithReminders"
              ? (internal.userText ?? internal.text)
              : (parsed?.text ?? visibleContent),
          ...(parsed ? { crossSession: parsed.metadata } : null),
        };
      });
    };
    return { items: [...laneItems("steering"), ...laneItems("follow-up")] };
  };

  // Pi only exposes whole-queue replacement. Keep Cake's process-lifetime item
  // identity and full input payload while rebuilding the authoritative Pi queue.
  const requeue = async (queues: {
    readonly steering: readonly TrackedQueueItem[];
    readonly "follow-up": readonly TrackedQueueItem[];
  }) => {
    // Publish the intended queue throughout Pi's whole-queue replacement, preserving
    // stable identities and payloads across its synchronous queue_update callbacks.
    trackedQueue = { steering: [...queues.steering], "follow-up": [...queues["follow-up"]] };
    rebuildingQueue = true;
    try {
      session.clearQueue();
      // Queue primitives never start an idle turn if a response settles during an edit.
      for (const item of queues.steering)
        await session.steer(item.content, imagesFor(item.attachments));
      for (const item of queues["follow-up"])
        await session.followUp(item.content, imagesFor(item.attachments));
    } finally {
      rebuildingQueue = false;
    }
  };

  const queuedForStop = (): TrackedQueue => {
    if (!rebuildingQueue) reconcileQueue();
    return {
      steering: [
        ...trackedQueue.steering,
        ...compactionQueue
          .filter((item) => item.delivery === "steer")
          .map((item) => ({
            itemId: item.itemId,
            ...(item.turnId ? { turnId: item.turnId } : null),
            text: item.text,
            content: item.content,
            attachments: item.attachments,
            renderUserMessageAsMarkdown: item.renderUserMessageAsMarkdown,
          })),
      ],
      "follow-up": [
        ...trackedQueue["follow-up"],
        ...compactionQueue
          .filter((item) => item.delivery === "follow-up")
          .map((item) => ({
            itemId: item.itemId,
            ...(item.turnId ? { turnId: item.turnId } : null),
            text: item.text,
            content: item.content,
            attachments: item.attachments,
            renderUserMessageAsMarkdown: item.renderUserMessageAsMarkdown,
            command: item.command,
          })),
      ],
    } satisfies TrackedQueue;
  };

  const holdQueues = (queues: TrackedQueue) => {
    const held = new Map(compactionQueue.map((entry) => [entry.itemId, entry]));
    compactionQueue = (["steering", "follow-up"] as const).flatMap((lane) =>
      queues[lane].map((entry) => ({
        ...held.get(entry.itemId),
        ...entry,
        delivery: lane === "steering" ? ("steer" as const) : ("follow-up" as const),
      })),
    );
    trackedQueue = { steering: [], "follow-up": [] };
    rebuildingQueue = true;
    try {
      session.clearQueue();
    } finally {
      rebuildingQueue = false;
    }
  };

  // Pi's display queue can still include inputs already pulled by the loop.
  // Peeking at follow-ups requires taking steering first. The caller must
  // replace the queues or restore those messages before yielding.
  const inspectUndispatched = () => {
    const agent = session.agent;
    const steeringMode = agent.steeringMode;
    const followUpMode = agent.followUpMode;
    try {
      agent.steeringMode = agent.followUpMode = "all";
      const next = agent.peekQueuedMessages();
      agent.clearSteeringQueue();
      const followUps = agent.peekQueuedMessages();
      return { steering: next[0] !== followUps[0] ? next : [], followUps };
    } finally {
      agent.steeringMode = steeringMode;
      agent.followUpMode = followUpMode;
    }
  };

  const holdUndispatched = async (late = false) => {
    const queues = queuedForStop();
    const { steering, followUps } = inspectUndispatched();
    for (const [lane, count] of [
      ["steering", steering.length],
      ["follow-up", followUps.length],
    ] as const) {
      const visible = trackedQueue[lane].length;
      const claimed = Math.max(0, visible - count);
      claimedInputs.push(...queues[lane].splice(0, claimed));
      // Input hooks still in flight when Pause took effect can append to Pi
      // later. Keep those arrivals behind the inputs we already held.
      if (late) queues[lane].push(...queues[lane].splice(0, visible - claimed));
    }
    const given = trackedQueue.steering.filter(
      (item) => item.direct && queues.steering.includes(item),
    );
    holdQueues({
      steering: queues.steering.filter((item) => !given.includes(item)),
      "follow-up": queues["follow-up"],
    });
    if (given.length) await requeue({ steering: given, "follow-up": [] });
  };

  /** After a stop, what Pi never read still goes out with the user's next message. */
  const holdFollowUps = async () => {
    const queues = queuedForStop();
    queuePaused = drainBetweenResponses = true;
    pausedAfterRestart = false;
    holdQueues({ steering: [], "follow-up": queues["follow-up"] });
    await requeue({
      steering: queues.steering.map((item) => ({ ...item, direct: true })),
      "follow-up": [],
    });
    syncQueuedParts();
  };

  const endStop = () => {
    stopRequested = endedBeforeAnswer = false;
    stepEnded?.resolve();
    stepEnded = undefined;
  };

  const replacePendingQueues = async (queues: TrackedQueue) => {
    if (queuePaused || drainBetweenResponses || stepEnded) {
      holdQueues(queues);
      if (compactionQueue.some((item) => item.direct)) void flushCompactionQueue();
      return;
    }
    if (
      abortCleanup !== undefined ||
      isCompacting() ||
      commandRunning ||
      queues["follow-up"].some((item) => item.command) ||
      flushingHeldQueue
    ) {
      const held = new Map(compactionQueue.map((entry) => [entry.itemId, entry]));
      const holdSteering = abortCleanup !== undefined || isCompacting() || commandRunning;
      const heldLanes = holdSteering
        ? (["steering", "follow-up"] as const)
        : (["follow-up"] as const);
      compactionQueue = heldLanes.flatMap((lane) =>
        queues[lane].map((entry) => ({
          ...entry,
          turnId: entry.turnId ?? held.get(entry.itemId)?.turnId,
          delivery: lane === "steering" ? ("steer" as const) : ("follow-up" as const),
        })),
      );
      await requeue({ steering: holdSteering ? [] : queues.steering, "follow-up": [] });
    } else {
      compactionQueue = [];
      await requeue(queues);
    }
  };

  const locatePendingPart = (partId: string) => {
    const queues = queuedForStop();
    const location = locateQueuedMessage(
      partId,
      queues.steering.map((item) => item.content),
      queues["follow-up"].map((item) => item.content),
    );
    if (!location || location.list === "pending") return undefined;
    const lane = location.list === "steering" ? "steering" : "follow-up";
    if (location.index < trackedQueue[lane].length) return location;
    const item = queues[lane][location.index];
    const index = compactionQueue.findIndex((candidate) => candidate.itemId === item?.itemId);
    return index < 0 ? undefined : { list: "pending" as const, index };
  };

  const stopActiveTurn = async () => {
    abortGeneration += 1;
    preparation.abort();
    preparation = new AbortController();
    queueGeneration += 1;
    endStop();
    const abortedTurnIds = turnCompletions.cancelExecuting();
    input.recovery.onAbort();
    input.cancelResponseRetries();
    if (session.isBashRunning) session.abortBash();
    await session.abort();
    await bashCompletion;
    return abortedTurnIds;
  };

  const runIdleCompaction = async (
    compact: () => Promise<IdleCompactionResult>,
  ): Promise<IdleCompactionResult> => {
    assertActive();
    if (
      abortCleanup !== undefined ||
      promptOperations > 0 ||
      session.isStreaming ||
      isCompacting() ||
      session.isBashRunning ||
      commandRunning ||
      restoringRun ||
      rebuildingQueue ||
      handingOff ||
      flushingHeldQueue ||
      compactionQueue.length > 0 ||
      session.getSteeringMessages().length > 0 ||
      session.getFollowUpMessages().length > 0
    )
      return { status: "busy" };
    // Reserve synchronously before the first await. New normal inputs use the
    // existing held-input lane until maintenance and snapshot publication settle.
    commandRunning = true;
    idleCompactionActive = true;
    try {
      return await compact();
    } finally {
      commandRunning = false;
      idleCompactionActive = false;
      void flushCompactionQueue();
    }
  };

  return {
    compactionQueuedMessages: () => compactionQueue.map((item) => item.text),
    handoffActive: () => handingOff,
    idleCompactionActive: () => idleCompactionActive,
    toolPruningActive: () => toolPruningActive,
    cancellationPending: () => abortCleanup !== undefined,
    writing: () =>
      !!(
        abortCleanup ||
        promptOperations ||
        session.isStreaming ||
        isCompacting() ||
        session.isBashRunning ||
        commandRunning ||
        restoringRun ||
        rebuildingQueue ||
        handingOff ||
        flushingHeldQueue ||
        toolPruningActive
      ),
    waitForStop: async () => {
      await abortCleanup;
      // Detached queue dispatch is not part of Pi's abort promise. Its own
      // completion path records command errors; here only quiescence matters.
      if (queuedCommand) await Promise.allSettled([queuedCommand]);
    },
    bashParts: () => (bashPart?.state === "running" ? [bashPart] : []),
    async withToolPruning(compact) {
      assertActive();
      if (
        abortCleanup ||
        promptOperations > 0 ||
        commandRunning ||
        session.isStreaming ||
        isCompacting() ||
        session.isBashRunning ||
        restoringRun ||
        rebuildingQueue ||
        handingOff ||
        flushingHeldQueue
      )
        throw new Error("Wait for the current operation before tool pruning");
      // Tree navigation sets Pi's compaction flag only during navigateTree and
      // emits no compaction_end. Reserve through snapshot publication and always
      // wake the held-input lane, including failed/cancelled navigation.
      toolPruningActive = true;
      try {
        return await compact();
      } finally {
        toolPruningActive = false;
        void flushCompactionQueue();
      }
    },
    queuedParts: () =>
      projectPendingInputParts(queuedForStop(), (turnId) =>
        turnCompletions.internalInputById(turnId),
      ),
    executingTurnIds: () => turnCompletions.executingIds(),
    queuePaused: isPaused,
    async setQueuePaused(paused) {
      assertActive();
      if (isPaused() === paused) return;
      if (paused) {
        if (
          !trackedQueue.steering.length &&
          !trackedQueue["follow-up"].length &&
          !compactionQueue.length &&
          !session.pendingMessageCount
        )
          return;
        queuePaused = drainBetweenResponses = true;
        await holdUndispatched();
      } else {
        // Pi starts nothing by itself that it was given while idle.
        if (!queuePaused && !session.isStreaming) holdQueues(queuedForStop());
        drainBetweenResponses = true;
        queuePaused = pausedAfterRestart = false;
        void flushCompactionQueue();
      }
      syncQueuedParts();
      await input.emitSnapshot();
    },
    queueChanged() {
      if (!rebuildingQueue) {
        claimRemoved("steering", session.getSteeringMessages());
        claimRemoved("follow-up", session.getFollowUpMessages());
        reconcileQueue();
      }
      // Pi emits queue_update synchronously, just before inserting into its agent
      // queue. Recheck after insertion for an admission whose input hook was in flight.
      const holds = () => queuePaused || drainBetweenResponses || stepEnded;
      if (
        !rebuildingQueue &&
        (queuePaused || stepEnded || (drainBetweenResponses && session.isStreaming))
      )
        queueMicrotask(() => {
          const undirected = [...trackedQueue.steering, ...trackedQueue["follow-up"]].some(
            (item) => !item.direct,
          );
          if (holds() && undirected && session.pendingMessageCount > 0)
            void holdUndispatched(true).then(syncQueuedParts);
        });
    },
    async prompt(...args) {
      // Reserve preparation and Pi delivery, not the lifetime of a queued turn.
      // Its completion promise intentionally stays pending across Stop/compaction.
      promptOperations += 1;
      let pending = true;
      const admitted = () => {
        if (!pending) return;
        pending = false;
        promptOperations -= 1;
      };
      try {
        await prompt(admitted, ...args);
      } finally {
        admitted();
      }
    },
    async beginEdit(...args) {
      promptOperations++;
      try {
        await beginEdit(...args);
      } finally {
        promptOperations--;
      }
    },
    compact: (instructions) => runCompact(instructions),
    compactIfIdle: (instructions) =>
      runIdleCompaction(async () => {
        try {
          // Pi compact() aborts first; only enter after reserving an idle target.
          await runCompact(instructions);
          return { status: "compacted" };
        } catch (error) {
          if (
            error instanceof Error &&
            (error.message === "Already compacted" ||
              error.message === "Nothing to compact (session too small)")
          )
            return { status: "unchanged" };
          throw error;
        }
      }),
    toolPruneIfIdle: (compact) =>
      runIdleCompaction(async () => {
        await compact();
        return { status: "compacted" };
      }),
    async queueCommand(command, onSettled) {
      if (!input.allowInputCommands)
        throw new Error("Commands are unavailable in report-only sessions");
      assertActive();
      const itemId = randomUUID();
      if (onSettled) void commandCompletions.track(itemId, itemId).then(onSettled, onSettled);
      const queues = queuedForStop();
      queues["follow-up"].push({
        itemId,
        text: command,
        content: command,
        command,
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });
      await replacePendingQueues(queues);
      syncQueuedParts();
      await input.emitSnapshot();
      void flushCompactionQueue();
      return { itemId, status: "queued" };
    },
    listQueuedMessages,
    pendingMessages,
    async reorderPendingMessage({ itemId, position }) {
      assertActive();
      if (!Number.isSafeInteger(position) || position < 1)
        throw new Error("Position must be a positive integer");
      const queues = queuedForStop();
      const lane = (["steering", "follow-up"] as const).find((candidate) =>
        queues[candidate].some((item) => item.itemId === itemId),
      );
      if (!lane) throw new Error(`Queued item ${itemId} no longer exists`);
      const source = queues[lane];
      if (position > source.length)
        throw new Error(`Position ${position} is outside the ${lane} lane`);
      const index = source.findIndex((item) => item.itemId === itemId);
      const [item] = source.splice(index, 1);
      source.splice(position - 1, 0, item!);
      await replacePendingQueues(queues);
      syncQueuedParts();
      await input.emitSnapshot();
      return pendingMessages();
    },
    async updateQueuedMessage(partId, text) {
      assertActive();
      const queues = queuedForStop();
      const location = locateQueuedMessage(
        partId,
        queues.steering.map((item) => item.content),
        queues["follow-up"].map((item) => item.content),
      );
      if (!location || location.list === "pending")
        throw new Error("That queued message is no longer available");
      const lane = location.list === "steering" ? "steering" : "follow-up";
      const item = queues[lane][location.index]!;
      const internal = item.turnId ? turnCompletions.internalInputById(item.turnId) : undefined;
      if (
        item.command ||
        isAutomaticInput(internal) ||
        parseCrossSessionMessage(item.content) ||
        parseScheduledMessage(stripPresentationModeReminder(item.content))
      )
        throw new Error("That queued message cannot be edited");
      if (!text.trim() && !item.attachments.length)
        throw new Error("Enter a message or keep an attachment");
      const oldText =
        internal?._tag === "UserWithReminders" ? (internal.userText ?? internal.text) : item.text;
      // Cake's own context blocks ride along in the model input: session updates, reports and
      // to-dos precede the person's words, the application view follows them. An edit replaces
      // only those words and keeps the hidden context on both sides.
      const userBody =
        internal?._tag === "UserWithReminders"
          ? splitContextReminders(internal.text, internal).text
          : "";
      const context =
        internal?._tag !== "UserWithReminders" || !userBody.startsWith(oldText)
          ? ""
          : internal.text.endsWith(userBody)
            ? internal.text.slice(0, internal.text.length - userBody.length)
            : internal.text.slice(0, Math.max(0, internal.text.indexOf(userBody)));
      const body = stripPresentationModeReminder(item.content);
      const offset = item.content.length - body.length;
      let found = item.content.indexOf(context + oldText, offset);
      let start = found + context.length;
      // Pi's visible queue content can carry only the person's words.
      if (found < 0 && context) start = found = item.content.indexOf(oldText, offset);
      if (found < 0 || !item.text.startsWith(context))
        throw new Error("That queued message cannot be edited");
      // Words added to an attachment-only message stay separate from that context.
      const words = context && !oldText && text && !context.endsWith("\n") ? `\n\n${text}` : text;
      const updatedText = context + words + item.text.slice(context.length + oldText.length);
      const updatedContent =
        item.content.slice(0, start) +
        words +
        (!oldText && !item.text && body && text ? "\n\n" : "") +
        item.content.slice(start + oldText.length);
      const updatedInternal =
        internal?._tag === "UserWithReminders"
          ? {
              ...internal,
              text: context + words + internal.text.slice(context.length + oldText.length),
              userText: text,
            }
          : internal;
      queues[lane][location.index] = { ...item, text: updatedText, content: updatedContent };
      if (item.turnId) turnCompletions.updateQueued(item.turnId, updatedContent, updatedInternal);
      await replacePendingQueues(queues);
      syncQueuedParts();
      await input.emitSnapshot();
      return listQueuedMessages();
    },
    async removeQueuedMessage(id) {
      assertActive();
      const queues = queuedForStop();
      const rows = [...queues.steering, ...queues["follow-up"]];
      const display = locateQueuedMessage(
        id,
        queues.steering.map((item) => item.content),
        queues["follow-up"].map((item) => item.content),
      );
      const itemId = display
        ? queues[display.list === "steering" ? "steering" : "follow-up"][display.index]?.itemId
        : id;
      const matches = rows.filter((item) => item.itemId === itemId);
      const item = matches[0];
      if (!item || matches.length !== 1 || rebuildingQueue)
        throw new Error("That queued message is no longer available");
      const held = compactionQueue.findIndex((entry) => entry.itemId === item.itemId);
      if (held >= 0) compactionQueue.splice(held, 1);
      else {
        // Pi can pull the head before message_start updates the display queue.
        // As for Pause, never put a claimed input back or cancel its completion.
        const lane = queues.steering.includes(item) ? "steering" : "follow-up";
        const index = trackedQueue[lane].indexOf(item);
        if (index < 0) throw new Error("That queued message is no longer available");
        const { steering, followUps } = inspectUndispatched();
        if (
          steering.length !== trackedQueue.steering.length ||
          followUps.length !== trackedQueue["follow-up"].length
        ) {
          for (const message of steering) session.agent.steer(message);
          throw new Error("The queue changed. Check the remaining messages before retrying.");
        }
        trackedQueue[lane].splice(index, 1);
      }
      if (item.command)
        commandCompletions.failHandledInput(
          item.itemId,
          new TurnCanceledError("Queued command was canceled"),
        );
      else if (item.turnId) turnCompletions.cancelQueued(item.turnId);
      if (held < 0) await requeue(trackedQueue);
      syncQueuedParts();
      await input.emitSnapshot();
      return listQueuedMessages();
    },
    async steerQueuedMessage(partId) {
      assertActive();
      const queues = queuedForStop();
      const location = locateQueuedMessage(
        partId,
        queues.steering.map((item) => item.content),
        queues["follow-up"].map((item) => item.content),
      );
      if (!location) throw new Error("That queued message is no longer available");
      if (location.list === "followUp" && queues["follow-up"][location.index]?.command)
        throw new Error("Commands execute between responses and cannot be steered");
      if (location.list === "followUp") {
        const [item] = queues["follow-up"].splice(location.index, 1);
        queues.steering.push(item!);
        await replacePendingQueues(queues);
        notifySteeringQueued();
        syncQueuedParts();
        await input.emitSnapshot();
      }
      return listQueuedMessages();
    },
    async sendQueuedMessageNow(partId) {
      assertActive();
      const generation = abortGeneration;
      if (abortCleanup || stepEnded) {
        await (abortCleanup ?? stepEnded?.promise);
        assertNotAborted(generation);
      }
      input.onTurnStarted?.();
      if (commandRunning)
        throw new Error("Wait for the executing command to finish before sending queued input now");
      if (
        !partId &&
        session.getSteeringMessages().length === 0 &&
        !compactionQueue.some((item) => item.delivery === "steer")
      )
        await waitForSteering();
      assertNotAborted(generation);
      assertActive();
      const queues = queuedForStop();
      const location = partId
        ? locatePendingPart(partId)
        : queues.steering.length > 0
          ? { list: "steering" as const, index: 0 }
          : undefined;
      if (!location) throw new Error("That queued message is no longer available");

      const lane =
        location.list === "pending"
          ? compactionQueue[location.index]?.delivery === "steer"
            ? "steering"
            : "follow-up"
          : location.list === "steering"
            ? "steering"
            : "follow-up";
      const laneIndex =
        location.list === "pending"
          ? compactionQueue
              .slice(0, location.index)
              .filter((item) => item.delivery === (lane === "steering" ? "steer" : "follow-up"))
              .length + trackedQueue[lane].length
          : location.index;
      const [selected] = queues[lane].splice(laneIndex, 1);
      if (!selected) throw new Error("That queued message is no longer available");
      assertImageSupport(selected.attachments);

      // Keep every item owned while the previous turn winds down. A second Stop
      // during this await must see even the selected input, not an empty queue.
      holdQueues(queuedForStop());
      let abortedTurnIds: string[];
      let handoffGeneration: number;
      handingOff = true;
      try {
        const stopping = stopActiveTurn();
        handoffGeneration = abortGeneration;
        abortedTurnIds = await stopping;
        assertNotAborted(handoffGeneration);
      } finally {
        handingOff = false;
      }
      if (selected.command) {
        if (!input.executeQueuedCommand) throw new Error("Queued commands are unavailable");
        commandRunning = true;
        commandCompletions.consume(selected.itemId);
        try {
          await replacePendingQueues(queues);
          syncQueuedParts();
          await input.emitSnapshot();
          assertNotAborted(handoffGeneration);
          await input.executeQueuedCommand(selected.command, preparation.signal);
        } finally {
          commandRunning = false;
          commandCompletions.finishHandledInput(selected.itemId);
          void flushCompactionQueue();
        }
        return { queued: await listQueuedMessages(), abortedTurnIds };
      }
      try {
        await replacePendingQueues(queues);
        syncQueuedParts();
        await input.emitSnapshot();
        assertNotAborted(handoffGeneration);
        await input.beforeIdleTurn(preparation.signal);
        assertNotAborted(handoffGeneration);
        await input.deliverTrackedUserMessage(
          selected.content,
          selected.renderUserMessageAsMarkdown,
          () =>
            input.withResponseRetries(() => {
              assertNotAborted(handoffGeneration);
              return session.prompt(selected.content, {
                images: imagesFor(selected.attachments),
                ...promptOptions,
              });
            }),
        );
        return { queued: await listQueuedMessages(), abortedTurnIds };
      } catch (error) {
        if (handoffGeneration !== abortGeneration && selected.turnId)
          turnCompletions.failHandledInput(
            selected.turnId,
            new TurnCanceledError("Send Now was stopped"),
          );
        throw error;
      }
    },
    async clearQueue() {
      queueGeneration += 1;
      reconcileQueue();
      trackedQueue = { steering: [], "follow-up": [] };
      const queued = session.clearQueue();
      turnCompletions.cancel(true);
      commandCompletions.cancel(true);
      const steering = [
        ...queued.steering,
        ...compactionQueue
          .filter((message) => message.delivery === "steer")
          .map((message) => message.text),
      ];
      const followUp = [
        ...queued.followUp,
        ...compactionQueue
          .filter((message) => message.delivery === "follow-up")
          .map((message) => message.text),
      ];
      compactionQueue = [];
      syncQueuedParts();
      await input.emitSnapshot();
      return { steering, followUp };
    },
    async cancelSteering() {
      reconcileQueue();
      const queued = {
        steering: [...session.getSteeringMessages()],
        followUp: [...session.getFollowUpMessages()],
      };
      await requeue({
        steering: [],
        "follow-up": [...trackedQueue.steering, ...trackedQueue["follow-up"]],
      });
      compactionQueue = compactionQueue.map((message) =>
        message.delivery === "steer" ? { ...message, delivery: "follow-up" } : message,
      );
      syncQueuedParts();
      await input.emitSnapshot();
      return {
        steering: [],
        followUp: [
          ...queued.steering,
          ...queued.followUp,
          ...compactionQueue.map((message) => message.text),
        ],
      };
    },
    reserveResolutionQueue() {
      const queues = queuedForStop();
      const inputs = (["steering", "follow-up"] as const).flatMap((lane) =>
        queues[lane].map((item): RuntimeRecoveryInput => {
          const internal = item.turnId ? turnCompletions.internalInputById(item.turnId) : undefined;
          return {
            turnId: item.turnId ?? item.itemId,
            text: item.text,
            attachments: item.attachments,
            markdown: item.renderUserMessageAsMarkdown ?? false,
            delivery: lane === "steering" ? "steer" : "follow-up",
            ...(internal ? { internal } : null),
          };
        }),
      );
      resolutionReserved = true;
      return {
        inputs,
        release: () => {
          resolutionReserved = false;
          if (!flushAfterResolutionReservation) return;
          flushAfterResolutionReservation = false;
          void flushCompactionQueue();
        },
      };
    },
    pendingRecoveryInputs() {
      const queues = queuedForStop();
      return (["steering", "follow-up"] as const).flatMap((lane) =>
        queues[lane].flatMap((item) => {
          if (!item.turnId) return [];
          const internal = turnCompletions.internalInputById(item.turnId);
          return [
            {
              turnId: item.turnId,
              delivery: lane === "steering" ? ("steer" as const) : ("follow-up" as const),
              text: item.text,
              ...(internal === undefined ? null : { internal }),
            },
          ];
        }),
      );
    },
    async restorePending(restored) {
      const content = contentForPresentation(
        restored.text,
        restored.attachments,
        "follow-up",
        restored.presentationMode,
        restored.responseMode,
      );
      const completion = turnCompletions.track(restored.turnId, content, true, restored.internal);
      pausedAfterRestart = true;
      compactionQueue.push({
        itemId: randomUUID(),
        turnId: restored.turnId,
        text: restored.text,
        content,
        attachments: restored.attachments,
        delivery: "follow-up",
        renderUserMessageAsMarkdown: restored.markdown,
        ...(restored.presentationMode === undefined
          ? null
          : { presentationMode: restored.presentationMode }),
      });
      syncQueuedParts();
      await completion;
    },
    async resume(turnId, content) {
      assertActive();
      input.recovery.onUserInput();
      const completion = turnCompletions.track(turnId, content);
      turnCompletions.consume(content);
      try {
        if (!session.isStreaming && !restoringRun) {
          restoringRun = true;
          await input.withResponseRetries(() =>
            session.sendCustomMessage(
              {
                customType: "cake.restart-recovery",
                content,
                details: { turnId },
                display: false,
              },
              { triggerTurn: true, deliverAs: "followUp" },
            ),
          );
        }
        await completion;
      } finally {
        turnCompletions.forget(turnId);
        restoringRun = false;
      }
    },
    internalInput(content) {
      const claimed = claimedInputs.find((item) => item.content === content);
      if (claimed)
        return claimed.turnId ? turnCompletions.internalInputById(claimed.turnId) : undefined;
      // Pi consumes steering before follow-ups. Bind provenance to that queue item,
      // not the first identical text admitted in another lane.
      for (const lane of ["steering", "follow-up"] as const) {
        const item = trackedQueue[lane].find((candidate) => candidate.content === content);
        if (item) return item.turnId ? turnCompletions.internalInputById(item.turnId) : undefined;
      }
      return turnCompletions.internalInput(content);
    },
    async cancelScheduledInput(turnId) {
      if (turnCompletions.executingIds().includes(turnId)) return;
      canceledScheduledInputs.add(turnId);
      const item = (await pendingMessages()).items.find((item) => item.turnId === turnId);
      if (item) await this.removeQueuedMessage(item.itemId);
    },
    nextUserTurnId(content) {
      const matches = (item: { readonly content: string }) => item.content === content;
      const owner =
        claimedInputs.find(matches) ??
        trackedQueue.steering.find(matches) ??
        trackedQueue["follow-up"].find(matches);
      return turnCompletions.waitingId(content, owner?.turnId);
    },
    consumeUserMessage(content) {
      const claimed = claimedInputs.findIndex((item) => item.content === content);
      if (claimed >= 0)
        return turnCompletions.consume(content, claimedInputs.splice(claimed, 1)[0]?.turnId);
      let turnId: string | undefined;
      for (const lane of ["steering", "follow-up"] as const) {
        const index = trackedQueue[lane].findIndex((item) => item.content === content);
        if (index >= 0) {
          turnId = trackedQueue[lane].splice(index, 1)[0]?.turnId;
          break;
        }
      }
      return turnCompletions.consume(content, turnId);
    },
    stopsAfterStep: () =>
      session.isStreaming && abortCleanup === undefined ? stopRequested : undefined,
    stopRequested: () => stopRequested,
    async stopAfterStep(stop) {
      assertActive();
      if (stepEnded) {
        if (stop) return;
        throw new Error("Pi has finished the step and is stopping.");
      }
      if (stop && (!session.isStreaming || abortCleanup)) throw new Error("Pi isn’t working now.");
      stopRequested = stop;
      await input.emitSnapshot();
    },
    endStep(step) {
      if (!stopRequested) return false;
      // Pi would go on with anything that it still holds.
      pausedAfterRestart = true;
      holdQueues(queuedForStop());
      compactionQueue = compactionQueue.map(({ direct: _direct, ...item }) => item);
      syncQueuedParts();
      if (step === "failed") return false;
      stepEnded ??= Promise.withResolvers<void>();
      endedBeforeAnswer = step === "tools";
      return true;
    },
    takeStoppedAfterStep: (turnId) => stoppedAfterStep.delete(turnId),
    settleTurn: () => {
      if (stopRequested) for (const id of turnCompletions.executingIds()) stoppedAfterStep.add(id);
      if (endedBeforeAnswer)
        turnCompletions.cancelExecuting("The user asked to stop after this step");
      else turnCompletions.settle();
      endStop();
      queueMicrotask(() => {
        void flushCompactionQueue();
      });
    },
    compactionEnded(willRetry) {
      restoreVoiceGuidance(session.sessionManager, input.delegates?.());
      restorePictures(session.sessionManager);
      if (!willRetry) void flushCompactionQueue();
    },
    async abort() {
      // A repeated Stop must also fence input waiting for the previous cleanup.
      if (abortCleanup) {
        abortGeneration += 1;
        return;
      }
      const queues = queuedForStop();
      pausedAfterRestart = true;
      let release: () => void = () => undefined;
      let reject: (error: unknown) => void = () => undefined;
      abortCleanup = new Promise<void>((resolve, fail) => {
        release = resolve;
        reject = fail;
      });
      // The detached join owns its failure; waiting inputs still receive it.
      void abortCleanup.catch(() => undefined);
      input.onAbortRequested?.();
      trackedQueue = { steering: [], "follow-up": [] };
      session.clearQueue();
      compactionQueue = (["steering", "follow-up"] as const).flatMap((lane) =>
        queues[lane].map(({ direct: _direct, ...item }) => ({
          ...item,
          delivery: lane === "steering" ? ("steer" as const) : ("follow-up" as const),
        })),
      );
      const stopping = stopActiveTurn();
      input.onAbortSignaled?.();
      void stopping
        .then(async () => {
          if (!input.isDisposed() && !queuePaused && !drainBetweenResponses) {
            // Read the held queue again: the user may have removed items during cleanup.
            const remaining = queuedForStop();
            compactionQueue = [];
            if (remaining["follow-up"].some((item) => item.command))
              await replacePendingQueues(remaining);
            else await requeue(remaining);
          }
        })
        .then(
          () => {
            abortCleanup = undefined;
            input.onAbortSettled?.();
            release();
            if (drainBetweenResponses) void flushCompactionQueue();
            syncQueuedParts();
            input.emitSnapshotInBackground();
          },
          (error: unknown) => {
            // Do not reuse a runtime whose cleanup failed.
            input.onAbortSettled?.(error);
            reject(error);
            input.emitSnapshotInBackground();
          },
        );
      syncQueuedParts();
      input.emitSnapshotInBackground();
    },
    dispose() {
      endStop();
      abortGeneration += 1;
      preparation.abort();
      queueGeneration += 1;
      turnCompletions.cancel();
      commandCompletions.cancel();
      compactionQueue = [];
      trackedQueue = { steering: [], "follow-up": [] };
      notifySteeringQueued();
    },
  };
}
