import { Schema } from "effect";
import { PresetContext } from "../model-presets/preset-context";

const nonEmptyBoundedString = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));

export const ThinkingLevel = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const PiModel = Schema.Struct({
  provider: nonEmptyBoundedString(256),
  providerName: nonEmptyBoundedString(512),
  id: nonEmptyBoundedString(512),
  name: nonEmptyBoundedString(1_024),
  reasoning: Schema.Boolean,
  supportedThinkingLevels: Schema.Array(ThinkingLevel).check(
    Schema.isMaxLength(7),
    Schema.isUnique(),
  ),
  fastMode: Schema.Boolean,
  input: Schema.Array(Schema.Literals(["text", "image"])).check(
    Schema.isMaxLength(2),
    Schema.isUnique(),
  ),
  authenticated: Schema.Boolean,
  available: Schema.Boolean,
  authSource: Schema.optionalKey(
    Schema.Literals([
      "stored",
      "runtime",
      "environment",
      "fallback",
      "models_json_key",
      "models_json_command",
    ]),
  ),
  authLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  authTypes: Schema.Array(Schema.Literals(["api_key", "oauth"])).check(
    Schema.isMaxLength(2),
    Schema.isUnique(),
  ),
});

export const PiNonChatModel = Schema.Struct({
  type: Schema.Literals(["image", "classifier"]),
  provider: PiModel.fields.provider,
  providerName: PiModel.fields.providerName,
  id: PiModel.fields.id,
  name: PiModel.fields.name,
  input: PiModel.fields.input,
  authenticated: PiModel.fields.authenticated,
  available: PiModel.fields.available,
  authSource: PiModel.fields.authSource,
  authLabel: PiModel.fields.authLabel,
  authTypes: PiModel.fields.authTypes,
});
export interface PiNonChatModel extends Schema.Schema.Type<typeof PiNonChatModel> {}

export const ModelSelection = Schema.Struct({
  preset: Schema.optionalKey(PresetContext),
  provider: nonEmptyBoundedString(256),
  modelId: nonEmptyBoundedString(512),
  thinkingLevel: ThinkingLevel,
  fastMode: Schema.Boolean,
});

/** Plain provider context for memory compactions sharing the coordinator prefix. */
export const CompletionChat = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      parameters: Schema.Record(Schema.String, Schema.Json),
    }),
  ),
  previous: Schema.Array(
    Schema.Struct({ role: Schema.Literals(["user", "assistant"]), text: Schema.String }),
  ),
});
export interface CompletionChat extends Schema.Schema.Type<typeof CompletionChat> {}

const completionFields = {
  selection: ModelSelection,
  context: Schema.String.check(Schema.isMaxLength(262_144)),
  maximumOutputCharacters: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_000 })),
  /** Omit for lifecycle-cancelled work such as conversation memory catch-up. */
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120_000 })),
  ),
};

/** One-off utility work (titles, rankings): Cake writes these short instructions itself. */
export const UtilityCompletionInput = Schema.Struct({
  ...completionFields,
  instructions: nonEmptyBoundedString(32_000),
  chat: Schema.optionalKey(Schema.Never),
});
export interface UtilityCompletionInput extends Schema.Schema.Type<typeof UtilityCompletionInput> {}

/** Memory summaries reuse the chat's own system prompt for its cache prefix, so they
 * accept any prompt length the chat's turns accept. */
export const ChatCompletionInput = Schema.Struct({
  ...completionFields,
  instructions: Schema.String.check(Schema.isMinLength(1)),
  chat: CompletionChat,
});
export interface ChatCompletionInput extends Schema.Schema.Type<typeof ChatCompletionInput> {}

/** Decode by kind (`chat` present or not) so a failure names the kind's own limit. */
export type BoundedCompletionInput = UtilityCompletionInput | ChatCompletionInput;

export class UnknownPiModelError extends Schema.TaggedError<UnknownPiModelError>()(
  "UnknownPiModelError",
  { provider: Schema.String, modelId: Schema.String },
) {}

export class UnauthenticatedPiModelError extends Schema.TaggedError<UnauthenticatedPiModelError>()(
  "UnauthenticatedPiModelError",
  { provider: Schema.String, modelId: Schema.String },
) {}

export class UnavailablePiModelError extends Schema.TaggedError<UnavailablePiModelError>()(
  "UnavailablePiModelError",
  { provider: Schema.String, modelId: Schema.String },
) {}

export class UnsupportedThinkingLevelError extends Schema.TaggedError<UnsupportedThinkingLevelError>()(
  "UnsupportedThinkingLevelError",
  {
    provider: Schema.String,
    modelId: Schema.String,
    thinkingLevel: ThinkingLevel,
    supportedThinkingLevels: Schema.Array(ThinkingLevel),
  },
) {}

export class UnsupportedFastModeError extends Schema.TaggedError<UnsupportedFastModeError>()(
  "UnsupportedFastModeError",
  { provider: Schema.String, modelId: Schema.String },
) {}

export class PiModelCatalogError extends Schema.TaggedError<PiModelCatalogError>()(
  "PiModelCatalogError",
  {
    operation: Schema.Literals(["load", "refresh"]),
    message: Schema.String,
  },
) {}

export class PiProviderAuthError extends Schema.TaggedError<PiProviderAuthError>()(
  "PiProviderAuthError",
  {
    operation: Schema.Literals(["login", "logout"]),
    provider: Schema.String,
    message: Schema.String,
  },
) {}

export const CompletionFailureCategory = Schema.Literals([
  "configuration",
  /** Cake built a request its own contract rejects: a Cake bug, never a model choice. */
  "invalid-request",
  "authentication",
  "transient",
  "empty-summary",
  "tool-output",
  "output-limit",
  "completion-failed",
]);
export type CompletionFailureCategory = Schema.Schema.Type<typeof CompletionFailureCategory>;

export class PiModelCompletionError extends Schema.TaggedError<PiModelCompletionError>()(
  "PiModelCompletionError",
  { message: Schema.String, category: Schema.optionalKey(CompletionFailureCategory) },
) {}

export type ThinkingLevel = typeof ThinkingLevel.Type;
export interface PiModel extends Schema.Schema.Type<typeof PiModel> {}
export interface ModelSelection extends Schema.Schema.Type<typeof ModelSelection> {}
export type PiModelResolutionError =
  | UnknownPiModelError
  | UnauthenticatedPiModelError
  | UnavailablePiModelError
  | UnsupportedThinkingLevelError
  | UnsupportedFastModeError;
