import { Schema } from "effect";
import { artifactPointerSchema } from "../artifacts/artifact-contract";
import { InterviewDefinition, InterviewResult } from "../interviews/interview";
import { SubagentReportOrigin } from "../subagents/subagent-data";
import { AgentUpdate } from "./agent-update";
import { InternalInput } from "./internal-input";
import { MessageReference } from "./message-reference";
import { OriginalInput } from "./original-input";
import { WidgetMessage } from "../widgets/widget-message";

/** Names the row a card belongs to: the part ID of a tool call, or `inputCardId` of a message. */
export const SessionCardCallId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);

const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What a message is that Cake sent by itself. Its words stay in the integration's transcript. */
export const InputOrigin = Schema.TaggedUnion({
  SubagentCompletion: { report: SubagentReportOrigin },
  AgentUpdate: {
    source: AgentUpdate.fields.source,
    /** Where the agent's own words are in the message. */
    start: position,
    end: position,
  },
  WorkboardDelivery: InternalInput.cases.WorkboardDelivery.fields,
  UpdateBatch: {
    reports: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        /** Where the report's JSON string is in the message. */
        start: position,
        end: position,
        /** The worker that wrote it. Another session is named in the report itself. */
        source: Schema.optionalKey(AgentUpdate.fields.source),
        sourceMessageRef: Schema.optionalKey(MessageReference),
      }),
    ),
  },
});
export type InputOrigin = typeof InputOrigin.Type;

/**
 * Proof that Cake itself published a card during one tool call, or sent a message by itself.
 * An integration owns its transcript, so what it reports is display text: only these records
 * may turn a tool row into a question, HTML visual or widget, or name the subagent a message is
 * from. No artifact payload or conversation text, except what the user said before Cake cleaned
 * it up, which the integration never gets.
 */
export const SessionCard = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    callId: SessionCardCallId,
    pointer: artifactPointerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("interview"),
    callId: SessionCardCallId,
    request: InterviewDefinition,
    /** Absent while the question is open, and when its turn ended without an answer. */
    result: Schema.optionalKey(InterviewResult),
  }),
  Schema.Struct({
    kind: Schema.Literal("input"),
    callId: SessionCardCallId,
    origin: InputOrigin,
  }),
  Schema.Struct({
    kind: Schema.Literal("original"),
    callId: SessionCardCallId,
    original: OriginalInput,
  }),
  /** The user sent it from a widget. Only then does Cake show its text and pictures as one. */
  Schema.Struct({
    kind: Schema.Literal("widget-message"),
    callId: SessionCardCallId,
    message: WidgetMessage,
  }),
  /** The agent called `messages.show-result`. */
  Schema.Struct({ kind: Schema.Literal("show-result"), callId: SessionCardCallId }),
]);
export type SessionCard = typeof SessionCard.Type;
/** A tool call can have the same ID as the message that led to it. */
export const inputCardId = (turnId: string) => `input:${turnId}`;
export type SessionCards = ReadonlyMap<string, SessionCard>;
