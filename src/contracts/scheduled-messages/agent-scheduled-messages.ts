import { Schema } from "effect";
import {
  sessionParentGuidance,
  sessionTargetDescription,
} from "../project-sessions/session-reference";
import type { JsonObject } from "../serialization/json-contract";
import { AgentListInput, agentListLabel, agentListPage } from "../agent/agent-list-data";
import { CakeModelSelection } from "../model-presets/cake-model-selection";
import { AgentTriggerCondition } from "../triggers/agent-triggers";
import {
  compareScheduledMessages,
  ScheduleRepeatSeconds,
  ScheduledMessage,
} from "./scheduled-message-data";

const timestampInput = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));

/** Agent-facing schedule request. The omitted target is the calling conversation itself. */
export const AgentScheduleInput = Schema.Struct({
  sessionId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)).annotate({
      description: `${sessionTargetDescription} Omit to schedule to the calling conversation itself.`,
    }),
  ),
  text: Schema.optionalKey(
    Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(100_000))).annotate({
      description: "Omit with model to change only the model, which wakes nobody.",
    }),
  ),
  model: Schema.optionalKey(
    CakeModelSelection.annotate({
      description:
        "The chat changes to this model first and keeps it. A Project Session can only use models of its own integration; a permanent chat can use any.",
    }),
  ),
  when: Schema.optionalKey(
    AgentTriggerCondition.annotate({ description: "Wait for this event instead of a time." }),
  ),
  repeat: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "With when: fire each time, not only once." }),
  ),
  until: Schema.optionalKey(
    timestampInput.annotate({
      description: "With when: give up at this ISO time. The message is then removed unsent.",
    }),
  ),
  sendAt: Schema.optionalKey(
    timestampInput.annotate({ description: "First send time as an ISO timestamp." }),
  ),
  delaySeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31_536_000 })).annotate({
      description: "First send after this many seconds; use instead of sendAt.",
    }),
  ),
  repeatEverySeconds: Schema.optionalKey(
    ScheduleRepeatSeconds.annotate({
      description:
        "Repeat this many seconds after actual Pi consumption (60 to 604800 seconds), until cancelled or repeatUntil. Without sendAt/delaySeconds the first send is one interval from now.",
    }),
  ),
  repeatUntil: Schema.optionalKey(
    timestampInput.annotate({ description: "ISO timestamp after which a repeat stops." }),
  ),
});
export type AgentScheduleInput = typeof AgentScheduleInput.Type;

export const agentScheduleSummary =
  "Send a message to yourself or another chat at a time or when something happens, or change its model then.";
export const agentScheduleGuidance = [
  sessionParentGuidance,
  "The concrete resolved destination is returned and stored, so later navigation does not retarget a schedule.",
  "Omit sessionId to schedule to the calling conversation (a self-reminder or check-in); Cake Chat, Project Chats and Project Sessions all work. Other targets accept cake-chat, project-chat:<hash> or a Project Session reference.",
  "Give sendAt (ISO) or delaySeconds for a one-off. Add repeatEverySeconds for a recurring check-in (optional repeatUntil); it keeps one ID and one pending entry.",
  "Active targets always receive safe-boundary steering without aborting tools; idle targets start normal execution. Admission/queueing is not delivery. A recurring schedule has at most one outstanding occurrence; its next due time is actual Pi input consumption plus the interval, not response completion or wall-clock cadence. Blocked tools never accumulate a backlog or catch-up burst.",
  "Choose by what you wait for. A time: sendAt, delaySeconds or repeatEverySeconds. An event: when. The result of a session or subagent that you start or message: its resultDelivery, which already brings you the answer. Use session-finished for sessions you didn't start, or to wake another chat.",
  "when fires once unless repeat is true. It fires at once if the event is already true: the limit is reached now, or the session is idle and has finished. A plan is back when all its used-up limits have reset. A finished session ended its turn and has no agents at work; a command it left running does not count. Failed, stopped, resolved and deleted ones count too, and the message says which.",
  "To go on once another session's work is merged, use session-merged with its id in when, leave out the outer sessionId so that you are the one it wakes, and end your turn. Never run a script that polls for the merge. Cake shows whom you wait for and wakes you once, also after a restart. cause.end in the message is merged, or not-merged if that session was resolved or deleted or its worktree discarded first. If it is merged already, the message comes at once. Refused: a session without a worktree of its own, projects that merge with pull requests, and sessions that would wait for each other.",
  "To go on when a plan runs out, set this up beforehand: plan-limit-hit with a message and a model on another plan, and plan-limit-reset with only the first model. Cake never picks a model. If the named model's plan is out too, the message waits for whichever plan is back first.",
  "For anything else, such as GitHub, a deploy or a file, write a check. Its output reaches the chat as data. With repeat it fires again for new output, or after a run without output, and at most 3 times without such a run. You can only set a check if you can run commands yourself.",
  "Schedules survive restart. sessions.scheduled lists them; sessions.cancel-scheduled stops one, including a recurring check-in when its task finishes or the user pauses it.",
];

export const agentTriggerExamples: readonly { input: JsonObject; description?: string }[] = [
  {
    input: {
      text: "Continue this work.",
      model: "GPT",
      when: { type: "plan-limit-hit", plan: "Claude" },
    },
    description: "Go on with another plan, by the name of its model preset.",
  },
  {
    input: { model: "Claude", when: { type: "plan-limit-reset", plan: "Claude" } },
    description: "Then change back, without a message.",
  },
  {
    input: {
      text: "The work this builds on is merged or was given up; cause.end says which. Go on with the task.",
      when: { type: "session-merged", sessionId: "4b7d2a10" },
    },
    description: "Wait for another session's work without a script.",
  },
  {
    input: {
      text: "The pull request has a review. Read it and answer.",
      when: {
        type: "check",
        script: "gh pr view 12 --json reviews --jq '.reviews[-1].state // empty'",
        everySeconds: 300,
      },
      until: "2030-01-04T17:00:00.000Z",
    },
  },
];

export const AgentScheduledListInput = Schema.Struct({
  ...AgentListInput.fields,
  sessionId: Schema.optionalKey(ScheduledMessage.fields.targetSessionId),
});
export const AgentScheduledReadInput = Schema.Struct({
  id: ScheduledMessage.fields.id,
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20_000 }))),
});

export function agentScheduledPage(messages: readonly ScheduledMessage[], input: AgentListInput) {
  const query = input.query?.toLowerCase();
  const selected = messages
    .filter((message) => !query || message.text?.toLowerCase().includes(query))
    .toSorted(compareScheduledMessages);
  const { items, ...page } = agentListPage(selected, input);
  return {
    ...page,
    messages: items.map(
      ({
        text,
        createdAt: _,
        createdBySessionId: __,
        scheduledBy: _____,
        repeatUntil: ___,
        attempt: ____,
        ...rest
      }) => ({
        ...rest,
        ...(text === undefined ? null : { label: agentListLabel(text.replace(/\s+/g, " ")) }),
      }),
    ),
  };
}

export function agentScheduledRead(
  messages: readonly ScheduledMessage[],
  input: typeof AgentScheduledReadInput.Type,
) {
  const message = messages.find((item) => item.id === input.id);
  if (!message)
    throw new Error("Scheduled message is no longer available; refresh sessions.scheduled.");
  const offset = input.offset ?? 0;
  const end = offset + (input.maxChars ?? 4_000);
  const { text, ...rest } = message;
  if (text === undefined) return rest;
  return {
    ...rest,
    text: text.slice(offset, end),
    totalChars: text.length,
    offset,
    nextOffset: end < text.length ? end : null,
  };
}
