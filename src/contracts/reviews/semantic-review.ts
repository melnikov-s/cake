import { uiPartSchema } from "../conversations/session-contract";
import { Schema, Option } from "effect";

/** Decode only canonical transcript parts; tool activity never becomes review rationale. */
export function reviewTranscriptText(parts: readonly Schema.Json[]) {
  return parts.flatMap((p) => {
    const part = Schema.decodeUnknownOption(uiPartSchema)(p);
    return Option.isSome(part) && part.value.kind === "text" && part.value.status === "complete"
      ? [part.value.text]
      : [];
  });
}

export const SemanticReviewTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("branch"),
    workspacePath: Schema.NonEmptyString,
    base: Schema.NonEmptyString,
    tip: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("tree"),
    workspacePath: Schema.NonEmptyString,
    parentSessionId: Schema.NonEmptyString,
  }),
]);
export type SemanticReviewTarget = typeof SemanticReviewTarget.Type;
const symbol = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  group: Schema.String,
  summary: Schema.String,
  before: Schema.String,
  after: Schema.String,
});
export const SemanticReviewFile = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["A", "M", "D", "E"]),
  additions: Schema.NullOr(Schema.Number),
  deletions: Schema.NullOr(Schema.Number),
  symbols: Schema.Array(symbol),
  imports: Schema.Array(Schema.String),
  diff: Schema.String,
  note: Schema.String,
  rationale: Schema.String,
});
export interface SemanticReviewFile extends Schema.Schema.Type<typeof SemanticReviewFile> {}
export const SemanticReviewSnapshot = Schema.Struct({
  base: Schema.String,
  tip: Schema.String,
  related: Schema.Array(SemanticReviewFile),
  subjects: Schema.Array(Schema.String),
  files: Schema.Array(SemanticReviewFile),
});
export interface SemanticReviewSnapshot extends Schema.Schema.Type<typeof SemanticReviewSnapshot> {}
export const SemanticReviewResult = Schema.Struct({
  ...SemanticReviewSnapshot.fields,
  members: Schema.Array(
    Schema.Struct({ sessionId: Schema.NonEmptyString, workingDirectory: Schema.NonEmptyString }),
  ),
});
export interface SemanticReviewResult extends Schema.Schema.Type<typeof SemanticReviewResult> {}
