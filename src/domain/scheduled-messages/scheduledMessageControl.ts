import { DateTime, Effect, Option } from "effect";
import type { BackendAgentInvocation } from "../../contracts/application/backend-agent-control";
import {
  agentScheduledPage,
  agentScheduledRead,
  type AgentScheduleInput,
} from "../../contracts/scheduled-messages/agent-scheduled-messages";
import {
  ScheduledMessageError,
  type ScheduledMessage,
} from "../../contracts/scheduled-messages/scheduled-message-data";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { describeWait } from "../../utils/trigger-text";
import { toJsonValue } from "../../utils/to-json-value";
import type { AgentControlCaller } from "../application/agentControl";
import { cakeModelCatalog, resolveCakeModelSelection } from "../model-presets/cake-model-selection";
import { resolveCondition, sessionTitle } from "../triggers/agentConditions";
import * as sessionReferences from "../project-sessions/sessionReferences";
import * as scheduledMessages from "./scheduledMessages";

type ScheduledMessageInvocation = Extract<
  BackendAgentInvocation,
  {
    name:
      | "sessions.schedule"
      | "sessions.scheduled"
      | "sessions.scheduled-info"
      | "sessions.cancel-scheduled";
  }
>;

const isoTime = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
};

type ScheduleTiming =
  | { readonly error: string }
  | {
      readonly error?: never;
      readonly sendAt?: string;
      readonly until?: string;
      readonly repeat?: boolean;
      readonly repeatEverySeconds?: number;
      readonly repeatUntil?: string;
    };

/** Resolve the first send and optional repeat from agent input against the current time. */
function scheduleTiming(input: AgentScheduleInput, now: number): ScheduleTiming {
  if (input.sendAt !== undefined && input.delaySeconds !== undefined)
    return { error: "Provide sendAt or delaySeconds, not both." };
  if (input.repeatUntil !== undefined && input.repeatEverySeconds === undefined)
    return { error: "repeatUntil requires repeatEverySeconds." };
  if (input.when !== undefined) {
    if (
      input.sendAt !== undefined ||
      input.delaySeconds !== undefined ||
      input.repeatEverySeconds !== undefined
    )
      return { error: "Wait for a time or for an event, not both. An event repeats with repeat." };
    const until = input.until === undefined ? undefined : isoTime(input.until);
    if (input.until !== undefined && until === undefined)
      return { error: "until must be an ISO timestamp." };
    return {
      ...(until === undefined ? null : { until }),
      ...(input.repeat ? { repeat: true } : null),
    };
  }
  if (input.repeat !== undefined || input.until !== undefined)
    return { error: "repeat and until require when. A time repeats with repeatEverySeconds." };
  const repeatUntil = input.repeatUntil === undefined ? undefined : isoTime(input.repeatUntil);
  if (input.repeatUntil !== undefined && repeatUntil === undefined)
    return { error: "repeatUntil must be an ISO timestamp." };
  let sendAt: string | undefined;
  if (input.sendAt !== undefined) sendAt = isoTime(input.sendAt);
  else if (input.delaySeconds !== undefined)
    sendAt = new Date(now + input.delaySeconds * 1_000).toISOString();
  else if (input.repeatEverySeconds !== undefined)
    sendAt = new Date(now + input.repeatEverySeconds * 1_000).toISOString();
  else return { error: "Provide when, sendAt, delaySeconds, or repeatEverySeconds." };
  if (sendAt === undefined) return { error: "sendAt must be an ISO timestamp." };
  return {
    sendAt,
    ...(input.repeatEverySeconds === undefined
      ? null
      : { repeatEverySeconds: input.repeatEverySeconds }),
    ...(repeatUntil === undefined ? null : { repeatUntil }),
  };
}

/** A permanent chat or a widget reads its own messages, and none from or to a session with task inputs. */
const canRead = Effect.fn("ScheduledMessageControl.canRead")(function* (
  { createdBySessionId, targetSessionId }: ScheduledMessage,
  caller: AgentControlCaller,
) {
  if (caller.kind === "project-session") return true;
  if (createdBySessionId === caller.sessionId || targetSessionId === caller.sessionId) return true;
  const inputs = yield* TaskInputStorage;
  if (createdBySessionId !== undefined && (yield* inputs.isRecipient(createdBySessionId)))
    return false;
  return !(yield* inputs.isRecipient(targetSessionId));
});

/** The agent asked for a model or a message that is not there. */
const invalidRequest = (operation: string) => (cause: unknown) =>
  new ScheduledMessageError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** Backend-owned scheduling controls. Chats and Project Sessions address the same durable
 * schedule; an omitted target means the calling conversation. */
export const invoke = Effect.fn("ScheduledMessageControl.invoke")(
  function* (invocation: ScheduledMessageInvocation, caller: AgentControlCaller) {
    const command = invocation.name;
    const fail = (error: string) => toJsonValue({ ok: false, command, error });
    const service = yield* Effect.serviceOption(ScheduledMessages);
    if (Option.isNone(service)) return fail("Scheduled messages are unavailable.");
    const provide = Effect.provideService(ScheduledMessages, service.value);
    const application = yield* ApplicationState;
    switch (invocation.name) {
      case "sessions.schedule": {
        const input = invocation.arguments;
        if (caller.kind === "widget" && input.sessionId === undefined)
          return fail(
            "Pass a sessionId. A widget can't receive messages; artifacts.schedules.configure runs its own handler at a set time.",
          );
        const targetSessionId =
          input.sessionId === undefined
            ? caller.sessionId
            : yield* sessionReferences.resolve(input.sessionId, caller.sessionId);
        const timing = scheduleTiming(input, DateTime.toEpochMillis(yield* DateTime.now));
        if (timing.error !== undefined) return fail(timing.error);
        const model =
          input.model === undefined
            ? undefined
            : yield* Effect.try({
                try: () =>
                  resolveCakeModelSelection(input.model, cakeModelCatalog(application.snapshot())),
                catch: invalidRequest(command),
              });
        const condition = input.when && (yield* resolveCondition(input.when, caller));
        const message = yield* scheduledMessages
          .schedule(
            {
              targetSessionId,
              createdBySessionId: caller.sessionId,
              ...(input.text === undefined ? null : { text: input.text }),
              ...(model ? { model } : null),
              ...(condition ? { condition } : null),
              ...timing,
            },
            "agent",
          )
          .pipe(provide);
        return toJsonValue({
          ok: true,
          command,
          target: { sessionId: targetSessionId },
          targetTitle: yield* sessionTitle(targetSessionId),
          scheduledMessage: {
            id: message.id,
            targetSessionId: message.targetSessionId,
            ...(message.sendAt === undefined ? null : { sendAt: message.sendAt }),
            ...(message.model ? { model: message.model } : null),
            ...(message.trigger
              ? { trigger: message.trigger, waitsFor: describeWait(message.trigger) }
              : null),
            ...(message.repeatEverySeconds === undefined
              ? null
              : { repeatEverySeconds: message.repeatEverySeconds }),
            ...(message.repeatUntil === undefined ? null : { repeatUntil: message.repeatUntil }),
          },
          status: "scheduled",
        });
      }
      case "sessions.scheduled": {
        const input = invocation.arguments;
        const sessionId =
          input.sessionId === undefined
            ? undefined
            : yield* sessionReferences.resolve(input.sessionId, caller.sessionId);
        const messages = yield* scheduledMessages.list(sessionId).pipe(provide);
        return toJsonValue({
          ok: true,
          command,
          ...agentScheduledPage(
            yield* Effect.filter(messages, (message) => canRead(message, caller)),
            input,
          ),
        });
      }
      case "sessions.scheduled-info": {
        const messages = yield* scheduledMessages.list().pipe(provide);
        const wanted = messages.find(({ id }) => id === invocation.arguments.id);
        if (wanted && !(yield* canRead(wanted, caller)))
          return fail("This message is from or to a session that contains task inputs.");
        return toJsonValue({
          ok: true,
          command,
          message: yield* Effect.try({
            try: () => agentScheduledRead(messages, invocation.arguments),
            catch: invalidRequest(command),
          }),
        });
      }
      case "sessions.cancel-scheduled": {
        const { id } = invocation.arguments;
        // The destination lets notices tell a self-cancel apart from cancelling another target's.
        const cancelled = (yield* scheduledMessages.list().pipe(provide)).find(
          (message) => message.id === id,
        );
        yield* scheduledMessages.cancel(id).pipe(provide);
        return toJsonValue({
          ok: true,
          command,
          id,
          ...(cancelled ? { target: { sessionId: cancelled.targetSessionId } } : null),
          status: "cancelled",
        });
      }
    }
  },
  (effect, invocation) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.succeed(
          toJsonValue({
            ok: false,
            command: invocation.name,
            error: cause instanceof Error ? cause.message : String(cause),
          }),
        ),
      ),
    ),
);
