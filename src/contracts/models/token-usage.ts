import { Schema } from "effect";

export const TokenUsagePeriod = Schema.Literals(["today", "7-days", "30-days"]);
export type TokenUsagePeriod = typeof TokenUsagePeriod.Type;

/** What a session was created as, even if the user takes it over later. */
export const TokenUsageKind = Schema.Literals([
  "project-chat",
  "cake-chat",
  "delegated",
  "subagent",
  "my-session",
  "side-chat",
  "automation",
  "other",
]);
export type TokenUsageKind = typeof TokenUsageKind.Type;

export const TokenUsageDimension = Schema.Literals(["project", "kind", "model"]);
export type TokenUsageDimension = typeof TokenUsageDimension.Type;

const Amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
export const TokenCounts = Schema.Struct({
  input: Amount,
  cacheWrite: Amount,
  cacheRead: Amount,
  output: Amount,
});
export interface TokenCounts extends Schema.Schema.Type<typeof TokenCounts> {}

/** One message: everything from a prompt until the next. See `MessageUsage` in the SDK. */
export const MessageUsage = Schema.Struct({
  context: Amount,
  steps: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  costUsd: Amount,
  costs: TokenCounts,
  exception: Schema.optionalKey(Schema.Literals(["first", "expired-cache"])),
});
export interface MessageUsage extends Schema.Schema.Type<typeof MessageUsage> {}

/** One row of an integration's answer. See `TokenUsageRow` in the integration SDK. */
export const TokenUsageRow = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  at: Schema.optionalKey(Schema.Finite),
  model: Schema.NonEmptyString,
  tokens: TokenCounts,
  costUsd: Schema.optionalKey(Amount),
  workingDirectory: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.Literals(["subagent", "side-chat", "other"])),
  messages: Schema.optionalKey(Schema.Array(MessageUsage)),
});
export interface TokenUsageRow extends Schema.Schema.Type<typeof TokenUsageRow> {}

/** The smallest unit of the view. Every breakdown is a sum of these. */
export const TokenUsageCell = Schema.Struct({
  sessionId: Schema.String,
  at: TokenUsageRow.fields.at,
  /** The ID of one of the report's projects. */
  project: Schema.String,
  kind: TokenUsageKind,
  model: Schema.String,
  tokens: TokenCounts,
  /** Absent when nobody knows the model's price. */
  costUsd: Schema.optionalKey(Amount),
  messages: TokenUsageRow.fields.messages,
});
export interface TokenUsageCell extends Schema.Schema.Type<typeof TokenUsageCell> {}

export const MissingTokenUsage = Schema.Struct({ name: Schema.String, reason: Schema.String });
export interface MissingTokenUsage extends Schema.Schema.Type<typeof MissingTokenUsage> {}

export const TokenUsageReport = Schema.Struct({
  since: Schema.Finite,
  until: Schema.Finite,
  projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  cells: Schema.Array(TokenUsageCell),
  /** Integrations whose sessions are not in the numbers. */
  missing: Schema.Array(MissingTokenUsage),
  /** Names of integrations that have numbers, but don't say where a message starts. */
  withoutMessages: Schema.Array(Schema.String),
});
export interface TokenUsageReport extends Schema.Schema.Type<typeof TokenUsageReport> {}

export const TokenUsageRequest = Schema.Struct({
  period: TokenUsagePeriod,
  /** Scan again, even if the last answer is recent. */
  refresh: Schema.optionalKey(Schema.Boolean),
});
export interface TokenUsageRequest extends Schema.Schema.Type<typeof TokenUsageRequest> {}

/** Why no report could be made at all. A single integration that fails is only `missing`. */
export class TokenUsageError extends Schema.TaggedError<TokenUsageError>()("TokenUsageError", {
  message: Schema.String,
}) {}
