import { Schema } from "effect";
import { artifactPointerSchema } from "../artifacts/artifact-contract";
import { InterviewDefinition, InterviewResult } from "../interviews/interview";

/** Matches a transcript part ID, because a card belongs to the row showing its tool call. */
export const SessionCardCallId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);

/**
 * Proof that Cake itself published a card during one tool call. An integration owns its
 * transcript, so what it reports is display text: only these records may turn a tool row
 * into a question, HTML visual or widget. No artifact payload or conversation text.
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
]);
export type SessionCard = typeof SessionCard.Type;
export type SessionCards = ReadonlyMap<string, SessionCard>;
