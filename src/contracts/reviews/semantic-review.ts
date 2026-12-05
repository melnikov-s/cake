import { Schema } from "effect";

const commitHash = Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/));

export const BranchReviewRange = Schema.Struct({
  workspacePath: Schema.NonEmptyString,
  baseName: Schema.NonEmptyString,
  base: commitHash,
  tip: commitHash,
});
export interface BranchReviewRange extends Schema.Schema.Type<typeof BranchReviewRange> {}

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
  status: Schema.Literals(["A", "M", "D"]),
  additions: Schema.NullOr(Schema.Number),
  deletions: Schema.NullOr(Schema.Number),
  symbols: Schema.Array(symbol),
  diff: Schema.String,
  note: Schema.String,
  rationale: Schema.String,
});
export interface SemanticReviewFile extends Schema.Schema.Type<typeof SemanticReviewFile> {}
/** Versioned digest of the immutable Git inputs and comparison scope. */
export const SemanticReviewRevision = Schema.String.check(Schema.isPattern(/^v1:[a-f0-9]{64}$/));

export const BranchReviewComparison = Schema.Struct({
  branch: Schema.NonEmptyString,
  revision: SemanticReviewRevision,
  range: BranchReviewRange,
});
export interface BranchReviewComparison extends Schema.Schema.Type<typeof BranchReviewComparison> {}

export const SemanticReviewSnapshot = Schema.Struct({
  revision: SemanticReviewRevision,
  base: Schema.String,
  tip: Schema.String,
  subjects: Schema.Array(Schema.String),
  files: Schema.Array(SemanticReviewFile),
});
export interface SemanticReviewSnapshot extends Schema.Schema.Type<typeof SemanticReviewSnapshot> {}
