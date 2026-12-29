import { Schema } from "effect";
import { sessionTargetDescription } from "../project-sessions/session-reference";
import { CheckInterval, CheckScript } from "./trigger-data";

const sessionReference = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
).annotate({ description: sessionTargetDescription });
const plan = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)).annotate({
  description: "Claude, or ChatGPT for the plan used through Pi (Codex).",
});

/** An event as an agent names it. Cake adds the names, and the folder of a check. */
export const AgentTriggerCondition = Schema.Union([
  Schema.Struct({ type: Schema.Literal("plan-limit-hit"), plan }),
  Schema.Struct({ type: Schema.Literal("plan-limit-reset"), plan }),
  Schema.Struct({ type: Schema.Literal("session-finished"), sessionId: sessionReference }),
  Schema.Struct({ type: Schema.Literal("session-merged"), sessionId: sessionReference }),
  Schema.Struct({
    type: Schema.Literal("group-finished"),
    name: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
    sessionIds: Schema.Array(sessionReference).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(50),
      Schema.isUnique(),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("check"),
    script: CheckScript.annotate({
      description:
        "Runs with /bin/sh in your working directory. Success with output fires, and the message gets the output. Success without output keeps waiting. A failure is shown to the user and does not fire.",
    }),
    everySeconds: CheckInterval.annotate({
      description: "60 to 86400. A run may take 60 seconds.",
    }),
  }),
]);
export type AgentTriggerCondition = typeof AgentTriggerCondition.Type;

const CheckRequest = Schema.Union([
  Schema.Struct({ when: Schema.Struct({ type: Schema.Literal("check") }) }),
  Schema.Struct({
    definition: Schema.Struct({
      trigger: Schema.Struct({ condition: Schema.Struct({ type: Schema.Literal("check") }) }),
    }),
  }),
  Schema.Struct({
    changes: Schema.Struct({
      trigger: Schema.Struct({ condition: Schema.Struct({ type: Schema.Literal("check") }) }),
    }),
  }),
]);
/** Whether an operation's input makes Cake run a script later. */
export const requestsCheck = Schema.is(CheckRequest);
