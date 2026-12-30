import { DateTime, Effect, Option, Schedule, Stream, Struct } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import * as projectSessionMetadata from "../project-sessions/projectSessionMetadata";
import * as projectSessionOperations from "../project-sessions/projectSessionOperations";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";
import * as discussionSessions from "../discussion-sessions/discussionSessions";
import * as discussionSessionReferences from "../discussion-sessions/discussionSessionReferences";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { inheritTaskInputProtection } from "../conversations/taskInputs";
import { supportsDelivery } from "../session-families/automaticDelivery";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import type { ConversationSnapshot } from "../../contracts/conversations/session-contract";
import { planIdOf, turnRefused } from "../../contracts/triggers/plan-limits";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { PlanLimits } from "../../services/plan-limits/PlanLimits";
import { resolveIntegrationModel } from "../model-preferences/integration-models";
import { initialState } from "../triggers/conditions";
import { wakeLinks, wakesItself } from "../triggers/loops";
import { admitMessage } from "../automations/automationMessages";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import type { PlanHold, WatchedSession } from "../../contracts/triggers/trigger-data";
import { lookForLimit, planHold, plans, reportingPlan } from "../triggers/plans";
import { mergeWaits, waitsForItself } from "../triggers/mergeWaits";
import { gatherSessionFacts, watchedSessions, worktreeOf } from "../triggers/sessionFacts";
import { ApplicationState } from "../../services/storage/ApplicationState";
import {
  ScheduledMessageError,
  type ScheduleMessageInput,
  type ScheduledMessage,
  type ScheduledMessageUpdate,
} from "../../contracts/scheduled-messages/scheduled-message-data";
import {
  encodeScheduledMessage,
  scheduledMessageOrigin,
  type ScheduledBy,
} from "../../contracts/conversations/scheduled-message-envelope";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import type { ScheduledInputReceipt } from "../../contracts/scheduled-messages/scheduled-input-receipt";

const asError = (operation: string) =>
  Effect.mapError(
    (cause: unknown) =>
      new ScheduledMessageError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  );

export const initialize = Effect.fn("ScheduledMessages.initialize")(function* () {
  const messages = yield* ScheduledMessages;
  return yield* messages.initialize().pipe(asError("initialize"));
});

export const list = Effect.fn("ScheduledMessages.list")(function* (targetSessionId?: string) {
  const { messages } = (yield* ScheduledMessages).snapshot();
  return messages.filter(
    (message) =>
      isWaiting(message) && (!targetSessionId || message.targetSessionId === targetSessionId),
  );
});

/** A message that the chat already read only waits for the outcome of its reply. */
const isWaiting = ({ attempt }: ScheduledMessage) => !attempt?.read;

/** Permanent chats have stable addresses rather than Project Session transcripts. A Project
 * Chat is a valid destination only while its project is registered. */
const validateTarget = Effect.fn("ScheduledMessages.validateTarget")(function* (
  targetSessionId: string,
) {
  if (targetSessionId === CAKE_CHAT_SESSION_ID) return;
  if (isCakeChatSideChatId(targetSessionId)) {
    yield* discussionSessionReferences.lookup(targetSessionId).pipe(asError("schedule"));
    return;
  }
  if (isCakeChatSessionId(targetSessionId)) {
    const projects = (yield* ApplicationState).snapshot().projects;
    if (projects.some((project) => projectChatSessionId(project.path) === targetSessionId)) return;
    return yield* new ScheduledMessageError({
      operation: "schedule",
      message: "Project Chat belongs to no registered project",
    });
  }
  yield* projectSessionMetadata.inspect({ sessionId: targetSessionId }).pipe(asError("schedule"));
});

const refuse = (message: string) => new ScheduledMessageError({ operation: "schedule", message });

/** The model as its owner runs it. A session keeps the integration it started with. */
const targetModel = Effect.fn("ScheduledMessages.targetModel")(function* (
  targetSessionId: string,
  wanted: NonNullable<ScheduleMessageInput["model"]>,
) {
  const model = yield* resolveIntegrationModel(wanted).pipe(asError("schedule"));
  if (!isCakeChatSessionId(targetSessionId)) {
    const bindings = yield* Effect.serviceOption(SessionBindingStorage);
    const { integration } = Option.isSome(bindings)
      ? yield* bindings.value.resolve(targetSessionId).pipe(asError("schedule"))
      : { integration: "pi" };
    if (integration !== (model.integration ?? "pi"))
      return yield* refuse(
        "This session can't move to that model, because it runs on another integration. Wait for the reset of its own plan instead, or set the trigger on the chat that owns it.",
      );
  }
  return { ...wanted, ...model };
});

const currentModel = ({ integration, model }: ConversationSnapshot) => ({
  integration,
  provider: model?.provider,
  modelId: model?.id,
});

/** Refuses to wait for a merge that Cake would never see, or that needs the waiting session. */
const checkMerge = Effect.fn("ScheduledMessages.checkMerge")(function* (
  { sessionId, title }: WatchedSession,
  targetSessionId: string,
) {
  const worktreeAt = Effect.fnUntraced(function* (id: string) {
    return isCakeChatSessionId(id) || isCakeChatSideChatId(id)
      ? undefined
      : yield* worktreeOf(yield* projectSessionMetadata.lookup({ sessionId: id }));
  }, asError("schedule"));
  const worktree = yield* worktreeAt(sessionId);
  if (!worktree)
    return yield* refuse(
      `“${title}” has no worktree of its own, so Cake merges nothing of it. Wait for its end with session-finished.`,
    );
  if ((yield* worktreeAt(targetSessionId))?.worktreePath === worktree.worktreePath)
    return yield* refuse(
      `“${title}” shares its worktree with this session, so both merge together`,
    );
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find(({ path }) => path === worktree.projectPath);
  if (project?.settings?.worktreeLanding === "pull-request")
    return yield* refuse(
      `“${title}” merges with a pull request, which Cake doesn't see. Wait with a check that asks for its state.`,
    );
});

/** Refuses what could never happen, or could never be answered, while the user can still act. */
const armedTrigger = Effect.fn("ScheduledMessages.armedTrigger")(function* (
  input: ScheduleMessageInput & {
    readonly condition: NonNullable<ScheduleMessageInput["condition"]>;
  },
  now: number,
) {
  const { condition, targetSessionId, model, until, repeat } = input;
  if (until !== undefined && Date.parse(until) <= now)
    return yield* refuse("The end must be in the future");
  if (watchedSessions(condition).some(({ sessionId }) => sessionId === targetSessionId))
    return yield* refuse("A chat can't wait for its own end");
  if (condition._tag === "SessionMerged") {
    if (repeat) return yield* refuse("The same work merges once, so this can't repeat");
    yield* checkMerge(condition.session, targetSessionId);
  }
  if (condition._tag === "PlanLimitHit" || condition._tag === "PlanLimitReset") {
    const { plan } = condition;
    if (!(yield* plans()).some(({ id }) => id === plan.id))
      return yield* refuse(`Cake can't see when ${plan.name} reaches a limit`);
    if (condition._tag === "PlanLimitReset") yield* lookForLimit(plan.id);
    else {
      const planId = model
        ? planIdOf(model)
        : yield* Effect.scoped(
            Effect.gen(function* () {
              const target = yield* acquireDeliveryTarget(targetSessionId);
              return planIdOf(currentModel(yield* target.snapshot()));
            }),
          ).pipe(asError("schedule"));
      if (planId === plan.id)
        return yield* refuse(
          model
            ? `The model must be on another plan than ${plan.name}`
            : `This chat runs on ${plan.name}, so it couldn't answer then. Name a model on another plan.`,
        );
    }
  }
  const limits = yield* PlanLimits;
  const sessions = yield* gatherSessionFacts([condition], { fresh: true });
  return {
    condition,
    state: initialState(condition, {
      now,
      outage: limits.outage,
      ...sessions,
    }),
    ...(repeat ? { repeat: true as const } : null),
    ...(until === undefined ? null : { until }),
  };
});

export const schedule = Effect.fn("ScheduledMessages.schedule")(function* (
  input: ScheduleMessageInput,
  scheduledBy: ScheduledBy,
) {
  // Hold the same admission as runtime writes through durable publication. Otherwise
  // handoff could see no schedules while a validated request was still saving.
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const create = createSchedule(input, scheduledBy);
  return yield* Option.isSome(bindings) &&
  !isCakeChatSessionId(input.targetSessionId) &&
  !isCakeChatSideChatId(input.targetSessionId)
    ? bindings.value.withAdmission(input.targetSessionId, "write", create).pipe(asError("schedule"))
    : create;
});

const createSchedule = Effect.fn("ScheduledMessages.createSchedule")(function* (
  input: ScheduleMessageInput,
  scheduledBy: ScheduledBy,
) {
  yield* validateTarget(input.targetSessionId);
  const { condition, sendAt } = input;
  const text = input.text?.trim();
  if (!text && !input.model) return yield* refuse("Give a message, a model, or both");
  if ((condition === undefined) === (sendAt === undefined))
    return yield* refuse("Give either a time or an event to wait for");
  if (condition && (input.repeatEverySeconds !== undefined || input.repeatUntil !== undefined))
    return yield* refuse("A repeat interval needs a time. An event repeats with repeat and until.");
  if (!condition && (input.repeat || input.until !== undefined))
    return yield* refuse("repeat and until need an event. A time repeats with an interval.");
  const at = yield* DateTime.now;
  const now = DateTime.formatIso(at);
  if (sendAt !== undefined && sendAt <= now)
    return yield* refuse("Scheduled send time must be in the future");
  if (
    sendAt !== undefined &&
    input.repeatUntil !== undefined &&
    Date.parse(input.repeatUntil) < Date.parse(sendAt)
  )
    return yield* refuse("repeatUntil must not be earlier than the first send time");
  const model = input.model && (yield* targetModel(input.targetSessionId, input.model));
  const trigger =
    condition && (yield* armedTrigger({ ...input, condition }, DateTime.toEpochMillis(at)));
  const message: ScheduledMessage = {
    id: crypto.randomUUID(),
    targetSessionId: input.targetSessionId,
    createdAt: now,
    ...(text ? { text } : null),
    ...(sendAt === undefined ? null : { sendAt }),
    ...(model ? { model } : null),
    ...(trigger ? { trigger } : null),
    ...(input.createdBySessionId === undefined
      ? null
      : { createdBySessionId: input.createdBySessionId }),
    scheduledBy,
    ...(input.repeatEverySeconds === undefined
      ? null
      : { repeatEverySeconds: input.repeatEverySeconds }),
    ...(input.repeatEverySeconds === undefined || input.repeatUntil === undefined
      ? null
      : { repeatUntil: input.repeatUntil }),
  };
  const messages = yield* ScheduledMessages;
  const automations = Option.getOrUndefined(yield* Effect.serviceOption(AutomationRecords));
  if (wakesItself(message, wakeLinks(messages.snapshot().messages, automations?.snapshot())))
    return yield* refuse(
      "Together with another repeating trigger, this would keep these chats waking each other",
    );
  if (text && input.createdBySessionId !== undefined)
    yield* admitMessage(input.createdBySessionId, input.targetSessionId).pipe(asError("schedule"));
  yield* messages
    .transact((current) => {
      // Looked at together with the write, so that of two sessions only one can wait for the other.
      const waits = mergeWaits(current);
      const circle = mergeWaits([message]).find((wait) => waitsForItself(wait, waits));
      return circle
        ? refuse(
            `“${circle.waitsFor.title}” itself waits for this session to merge, directly or through others, so neither would go on. One of you has to merge first.`,
          )
        : Effect.succeed([...current, message]);
    })
    .pipe(asError("schedule"));
  return message;
});

/** Called under the delivery gate, after the transcript import commits. Ownership is
 * one atomic write; any reserved occurrence still belongs to its old receipt scope. */
export const transferOwnership = Effect.fn("ScheduledMessages.transferOwnership")(function* (
  sourceSessionId: string,
  targetSessionId: string,
) {
  const messages = yield* ScheduledMessages;
  if (!messages.snapshot().messages.some((item) => item.targetSessionId === sourceSessionId))
    return;
  yield* messages.transact((current) =>
    Effect.succeed(
      current.map((item) =>
        item.targetSessionId === sourceSessionId
          ? {
              ...item,
              targetSessionId,
              // Merged into the chat it watches, it would keep that chat going.
              ...(item.trigger?.repeat &&
              watchedSessions(item.trigger.condition).some(
                ({ sessionId }) => sessionId === targetSessionId,
              )
                ? { trigger: Struct.omit(item.trigger, ["repeat"]) }
                : null),
              ...(item.pendingOccurrenceId === undefined
                ? null
                : {
                    pendingOccurrenceSessionId: item.pendingOccurrenceSessionId ?? sourceSessionId,
                  }),
            }
          : item,
      ),
    ),
  );
});

export const cancel = Effect.fn("ScheduledMessages.cancel")(function* (id: string) {
  const messages = yield* ScheduledMessages;
  // Keep a durable cancellation intent until only this schedule's pending inputs are removed.
  const message = yield* messages.withDelivery(
    Effect.gen(function* () {
      const current = messages.snapshot().messages.find((item) => item.id === id);
      if (!current)
        return yield* new ScheduledMessageError({
          operation: "cancel",
          message: "Cake could not find that scheduled message",
        });
      yield* updateMessage(id, (item) => ({ ...item, cancelRequested: true }));
      return current;
    }),
  );
  yield* reconcile(message).pipe(asError("cancel"));
});

/** Without a target, every message that waits in any chat. */
export const observe = Effect.fn("ScheduledMessages.observe")(function* (targetSessionId?: string) {
  const messages = yield* ScheduledMessages;
  return messages.changes().pipe(
    Stream.map((snapshot) => ({
      revision: snapshot.revision,
      messages: snapshot.messages.filter(
        (message) =>
          isWaiting(message) &&
          (targetSessionId === undefined || message.targetSessionId === targetSessionId),
      ),
    })),
    Stream.mapAccum<
      { revision: number; previous: ReadonlyArray<ScheduledMessage> | undefined },
      { revision: number; messages: ReadonlyArray<ScheduledMessage> },
      ScheduledMessageUpdate
    >(
      () => ({ revision: 0, previous: undefined }),
      (state, current) => {
        const nextRevision = state.revision + 1;
        if (state.previous === undefined) {
          const update: ScheduledMessageUpdate = {
            _tag: "Snapshot",
            revision: nextRevision,
            messages: current.messages,
          };
          return [{ revision: nextRevision, previous: current.messages }, [update]];
        }
        const previousById = new Map(state.previous.map((message) => [message.id, message]));
        const currentById = new Map(current.messages.map((message) => [message.id, message]));
        const events: ScheduledMessageUpdate[] = [];
        let revision = state.revision;
        for (const message of current.messages) {
          if (previousById.get(message.id) === message) continue;
          revision += 1;
          events.push({
            _tag: "Event",
            revision,
            event: { _tag: "Upserted", message },
          });
        }
        for (const message of state.previous) {
          if (currentById.has(message.id)) continue;
          revision += 1;
          events.push({ _tag: "Event", revision, event: { _tag: "Removed", id: message.id } });
        }
        return [{ revision, previous: current.messages }, events];
      },
    ),
  );
});

/** No fixed cadence or catch-up: the next interval starts at confirmed consumption. */
const nextSendAt = (message: ScheduledMessage, consumedAt: number) => {
  if (message.repeatEverySeconds === undefined) return undefined;
  const next = consumedAt + message.repeatEverySeconds * 1_000;
  if (message.repeatUntil !== undefined && next > Date.parse(message.repeatUntil)) return undefined;
  return new Date(next).toISOString();
};

const updateMessage = Effect.fn("ScheduledMessages.updateMessage")(function* (
  id: string,
  transition: (message: ScheduledMessage) => ScheduledMessage | undefined,
) {
  yield* (yield* ScheduledMessages)
    .transact((current) =>
      Effect.succeed(
        current.flatMap((item) => {
          if (item.id !== id) return [item];
          const next = transition(item);
          return next ? [next] : [];
        }),
      ),
    )
    .pipe(asError("deliver"));
});

const acquireDeliveryTarget = Effect.fn("ScheduledMessages.acquireDeliveryTarget")(function* (
  sessionId: string,
) {
  // Revalidate permanent addresses too: a removed project must not be silently resurrected.
  if (isCakeChatSideChatId(sessionId))
    return yield* discussionSessions.acquireBySessionId(sessionId);
  yield* validateTarget(sessionId);
  return isCakeChatSessionId(sessionId)
    ? yield* cakeChatTargets.acquireAvailable(sessionId)
    : yield* projectSessionOperations.prepareAgentCommand({ sessionId });
});

const withoutOccurrence = (message: ScheduledMessage): ScheduledMessage =>
  Struct.omit(message, [
    "pendingOccurrenceId",
    "pendingOccurrenceSessionId",
    "deliveryError",
    "hold",
    "attempt",
  ]);

/** It is done, unless it repeats. */
const finished = (message: ScheduledMessage): ScheduledMessage | undefined => {
  const { sendAt: _, cause: __, ...waiting } = withoutOccurrence(message);
  return message.trigger?.repeat ? waiting : undefined;
};

const acknowledgeDelivery = Effect.fn("ScheduledMessages.acknowledgeDelivery")(function* (
  message: ScheduledMessage,
  consumedAt: number,
) {
  const next = nextSendAt(message, consumedAt);
  yield* updateMessage(message.id, (item) => {
    if (next) return { ...withoutOccurrence(item), sendAt: next };
    if (!item.attempt || item.repeatEverySeconds !== undefined) return finished(item);
    return { ...withoutOccurrence(item), attempt: { ...item.attempt, read: true } };
  });
});

/** Its own turn. The plan can refuse other chats, or the next message here, while this is answered. */
const wasRefused = Effect.fn("ScheduledMessages.wasRefused")(function* ({
  attempt,
}: ScheduledMessage) {
  return (
    attempt !== undefined && turnRefused((yield* PlanLimits).outage(attempt.planId), attempt.turnId)
  );
});

/** Once the reply is over. A refused message goes out again when its plan is back. */
const settleReply = Effect.fn("ScheduledMessages.settleReply")(function* (
  message: ScheduledMessage,
  handle: CakeSessionHandle | undefined,
) {
  if (handle && ((yield* handle.snapshot()).streaming || (yield* handle.currentTurnIds()).length))
    return;
  const refused = yield* wasRefused(message);
  yield* updateMessage(message.id, (item) => (refused ? withoutOccurrence(item) : finished(item)));
});

/** The rule of a sent message, applied when the chat gets the text. */
const passOnProtection = Effect.fn("ScheduledMessages.passOnProtection")(function* (
  { text, createdBySessionId, targetSessionId }: ScheduledMessage,
  handle: CakeSessionHandle,
) {
  if (text === undefined || createdBySessionId === undefined) return;
  if (handle.profile === "CakeChatSession") return;
  yield* inheritTaskInputProtection(createdBySessionId, targetSessionId);
});

/** Where a due message can go now: to its own model, or as the chat is, or nowhere yet. */
const route = Effect.fn("ScheduledMessages.route")(function* (
  message: ScheduledMessage,
  snapshot: ConversationSnapshot,
) {
  const current = currentModel(snapshot);
  const own = message.model;
  const hold = yield* planHold(own ?? current);
  if (!hold) return { model: own };
  const condition = message.trigger?.condition;
  if (condition?._tag !== "PlanLimitHit" || condition.plan.id !== planIdOf(current))
    return { hold };
  // Both plans ran out. The chat goes on with whichever is back first.
  const other = yield* planHold(current);
  if (!other) return { model: undefined };
  return { hold: (other.until ?? "9999") < (hold.until ?? "9999") ? other : hold };
});

const sameHold = (left: PlanHold | undefined, right: PlanHold) =>
  left?.plan.id === right.plan.id && left.until === right.until && left.refused === right.refused;

const reconcileInput = Effect.fn("ScheduledMessages.reconcileInput")(function* (
  message: ScheduledMessage,
  handle: CakeSessionHandle,
) {
  if (message.pendingOccurrenceSessionId !== undefined && !message.cancelRequested) {
    // The merge drained the native queue and active turns before switching ownership.
    // If this occurrence was reserved but never admitted, retry the SAME ID at
    // the new target next pass. Never submit a transferred occurrence here.
    const receipt = yield* readReceipt(message.pendingOccurrenceId, handle);
    if (!receipt) {
      yield* updateMessage(message.id, (item) => Struct.omit(item, ["pendingOccurrenceSessionId"]));
    } else {
      yield* settleReceipt(message, receipt);
    }
    return;
  }
  if (message.attempt?.read && !message.cancelRequested) return yield* settleReply(message, handle);
  const pending = (yield* handle.pendingMessages()).items;
  const queued = pending
    .flatMap((item) => {
      const scheduled = parseScheduledMessage(item.text);
      return scheduled?.origin.id === message.id ? [{ item, origin: scheduled.origin }] : [];
    })
    .sort((a, b) => a.origin.sendAt.localeCompare(b.origin.sendAt));
  if (message.cancelRequested) {
    for (const { item } of queued) yield* handle.removeQueuedMessage(item.partId ?? item.itemId);
    // Also withdraw an accepted input still preparing (not yet visible in the queue).
    if (
      message.pendingOccurrenceId &&
      handle.cancelScheduledInput &&
      !queued.some(({ item }) => (item.turnId ?? item.itemId) === message.pendingOccurrenceId)
    ) {
      const receipt = yield* readReceipt(message.pendingOccurrenceId, handle);
      if (receipt?.status === "pending")
        yield* handle.cancelScheduledInput(message.pendingOccurrenceId);
    }
    yield* updateMessage(message.id, () => undefined);
    return;
  }
  // Adopt the oldest legacy occurrence with its exact input identity; coalesce only siblings
  // of this schedule. Never replace unrelated follow-ups or abort an executing tool/turn.
  if (!message.pendingOccurrenceId && queued[0]) {
    const { item, origin } = queued[0];
    message = {
      ...message,
      sendAt: origin.sendAt,
      pendingOccurrenceId: item.turnId ?? item.itemId,
    };
    const adopted = message;
    yield* updateMessage(message.id, () => adopted);
  }
  const snapshot = yield* handle.snapshot();
  if (
    snapshot.integration &&
    snapshot.integration !== "pi" &&
    !snapshot.integrationCapabilities?.receipts
  )
    return yield* new ScheduledMessageError({
      operation: "deliver",
      message: "The target integration cannot acknowledge scheduled inputs.",
    });
  // A new model starts with a turn of its own.
  const canSteer = !message.model && supportsDelivery(snapshot, "steer");
  for (const { item } of queued) {
    if ((item.turnId ?? item.itemId) !== message.pendingOccurrenceId)
      yield* handle.removeQueuedMessage(item.partId ?? item.itemId);
    else if (canSteer && item.lane !== "steering")
      yield* handle.steerQueuedMessage(item.partId ?? item.itemId);
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const { sendAt } = message;
  if (sendAt === undefined || (!message.pendingOccurrenceId && sendAt > now)) return;
  if (message.pendingOccurrenceId) {
    const receipt = yield* readReceipt(message.pendingOccurrenceId, handle);
    // An older Cake may have submitted it without this.
    if (receipt?.status === "consumed") yield* passOnProtection(message, handle);
    if (receipt) return yield* settleReceipt(message, receipt);
  }
  const routed = yield* route(message, snapshot);
  if (routed.hold) {
    const { hold } = routed;
    if (!sameHold(message.hold, hold))
      yield* updateMessage(message.id, (item) => ({ ...item, hold }));
    return;
  }
  const { text } = message;
  if (text !== undefined && !message.pendingOccurrenceId) {
    message = { ...withoutHold(message), pendingOccurrenceId: crypto.randomUUID() };
    const pending = message;
    // Persist identity before submission, including one-shots. A restart retries the same ID.
    yield* updateMessage(message.id, () => pending);
  }
  const busy = snapshot.streaming || (yield* handle.currentTurnIds()).length > 0;
  // Non-steering targets can still accept scheduled prompts at idle. Keep the
  // durable occurrence parked rather than overtaking a person or faking steer.
  // A queue that a refused turn paused would keep a message for another model waiting for good.
  if (
    !canSteer &&
    (busy ||
      (message.model
        ? !snapshot.queuePaused && pending.length
        : snapshot.queuePaused || pending.length))
  )
    return;
  if (routed.model) {
    const switched = yield* handle.switchModel(routed.model);
    if (switched.status === "failed")
      return yield* new ScheduledMessageError({
        operation: "deliver",
        message: switched.error ?? "The model could not be changed",
      });
  }
  const occurrenceId = message.pendingOccurrenceId;
  if (text === undefined) {
    yield* updateMessage(message.id, finished);
    yield* handle.publishSessionChanged();
    return;
  }
  if (!occurrenceId)
    return yield* new ScheduledMessageError({
      operation: "deliver",
      message: "Missing persisted occurrence identity",
    });
  const planId = yield* reportingPlan(routed.model ?? currentModel(snapshot));
  if (planId !== undefined) {
    message = { ...message, attempt: { turnId: occurrenceId, planId } };
    const attempted = message;
    yield* updateMessage(message.id, () => attempted);
  }
  yield* passOnProtection(message, handle);
  yield* handle.submit({
    turnId: occurrenceId,
    text: encodeScheduledMessage(text, scheduledMessageOrigin({ ...message, sendAt })),
    delivery: canSteer ? "steer" : "prompt",
    attachments: [],
    markdown: false,
  });
  yield* handle.publishSessionChanged();
  // Idle intake can already be consumed by now; observe its real receipt without
  // delaying status publication to the next worker pass (or waiting for its reply).
  const delivered = yield* readReceipt(occurrenceId, handle);
  if (delivered?.status === "consumed") yield* acknowledgeDelivery(message, delivered.consumedAt);
});

const withoutHold = (message: ScheduledMessage): ScheduledMessage => Struct.omit(message, ["hold"]);

const readReceipt = Effect.fn("ScheduledMessages.readReceipt")(function* (
  occurrenceId: string | undefined,
  handle: CakeSessionHandle,
) {
  if (!occurrenceId)
    return yield* new ScheduledMessageError({
      operation: "deliver",
      message: "Missing persisted occurrence identity",
    });
  if (!handle.scheduledInputReceipt)
    return yield* new ScheduledMessageError({
      operation: "deliver",
      message: "Target has no consumption acknowledgement",
    });
  return yield* handle.scheduledInputReceipt(occurrenceId);
});

const settleReceipt = Effect.fn("ScheduledMessages.settleReceipt")(function* (
  message: ScheduledMessage,
  receipt: ScheduledInputReceipt,
) {
  if (receipt.status === "consumed") yield* acknowledgeDelivery(message, receipt.consumedAt);
  if (receipt.status === "canceled") {
    // Withdrawing an occurrence never silently re-injects it or restarts recurrence.
    yield* updateMessage(message.id, () => undefined);
  }
  if (receipt.status === "failed" && (yield* wasRefused(message)))
    return yield* updateMessage(message.id, withoutOccurrence);
  if (receipt.status === "failed")
    return yield* new ScheduledMessageError({ operation: "deliver", message: receipt.message });
});

const reconcile = Effect.fn("ScheduledMessages.reconcile")(function* (
  candidate: ScheduledMessage,
  existingOnly = false,
) {
  const messages = yield* ScheduledMessages;
  const sessionId = candidate.pendingOccurrenceSessionId ?? candidate.targetSessionId;
  const currentCandidate = () =>
    messages
      .snapshot()
      .messages.find(
        (item) =>
          item.id === candidate.id &&
          item.targetSessionId === candidate.targetSessionId &&
          item.pendingOccurrenceSessionId === candidate.pendingOccurrenceSessionId,
      );
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      // Future legacy schedules may inspect an already assembled queue, but must not open
      // or restore a resolved/idle target before their due time. Acquisition stays outside
      // the short cancellation/admission gate so an unavailable target cannot hold it.
      const handle = existingOnly
        ? yield* (yield* CakeSessionRuntimes)
            .acquireSession(sessionId)
            .pipe(
              Effect.catch((error) =>
                error.operation === "acquireSession" &&
                error.message.includes("has not been assembled")
                  ? Effect.succeed(undefined)
                  : Effect.fail(error),
              ),
            )
        : yield* acquireDeliveryTarget(sessionId);
      if (!handle) {
        if (candidate.attempt?.read) yield* settleReply(candidate, undefined);
        return;
      }
      if (existingOnly) yield* validateTarget(sessionId);
      yield* messages.withDelivery(
        Effect.gen(function* () {
          // A merge may have changed ownership while target acquisition was in progress.
          const message = currentCandidate();
          if (!message) return;
          yield* reconcileInput(message, handle);
          const latest = messages.snapshot().messages.find((item) => item.id === message.id);
          if (latest?.deliveryError)
            yield* updateMessage(message.id, (item) => {
              const { deliveryError: _, ...rest } = item;
              return rest;
            });
        }),
      );
    }),
  ).pipe(Effect.result);
  if (result._tag === "Failure") {
    const error = result.failure instanceof Error ? result.failure.message : String(result.failure);
    yield* messages.withDelivery(
      Effect.gen(function* () {
        const current = currentCandidate();
        if (current && current.deliveryError !== error)
          yield* updateMessage(candidate.id, (item) => ({ ...item, deliveryError: error }));
      }),
    );
    return yield* Effect.fail(result.failure);
  }
});

/** Their target need not be opened just to find its plan still out. One that is open can have
 * changed its model meanwhile. */
const stillHeld = Effect.fn("ScheduledMessages.stillHeld")(function* (
  due: readonly ScheduledMessage[],
) {
  const limits = yield* PlanLimits;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  return new Set(
    due
      .filter(
        ({ hold, model }) => hold && limits.availability(hold.plan.id, now, model?.modelId).out,
      )
      .map(({ id }) => id),
  );
});

const deliverDue = Effect.fn("ScheduledMessages.deliverDue")(function* (includeFuture = false) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const isDue = ({ sendAt }: ScheduledMessage) => sendAt !== undefined && sendAt <= now;
  const due = (yield* ScheduledMessages)
    .snapshot()
    .messages.filter(
      (message) =>
        (includeFuture && message.sendAt !== undefined) ||
        message.cancelRequested ||
        message.pendingOccurrenceId ||
        isDue(message),
    );
  const held = yield* stillHeld(due);
  yield* Effect.forEach(
    due,
    (message) =>
      reconcile(
        message,
        !message.pendingOccurrenceId &&
          !message.cancelRequested &&
          (!isDue(message) || message.attempt?.read || held.has(message.id)),
      ).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Scheduled message delivery failed", error).pipe(
            Effect.annotateLogs({ scheduledMessageId: message.id }),
          ),
        ),
        Effect.ignore,
      ),
    { concurrency: 4, discard: true },
  );
});

export const runWorker = Effect.gen(function* () {
  // On restart also discover/coalesce old queue entries whose schedule already advanced.
  yield* deliverDue(true);
  return yield* deliverDue().pipe(Effect.repeat(Schedule.spaced("1 second")));
});
