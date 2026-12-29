import { Schema, Struct } from "effect";
import { CatalogModel, ModelSelection, ThinkingLevel } from "../models/catalog";
export { ModelSelection, ThinkingLevel };
import type { ModelCatalogError, ModelResolutionError } from "../models/model-errors";
export {
  UnknownPiModelError,
  UnauthenticatedPiModelError,
  UnavailablePiModelError,
  UnsupportedThinkingLevelError,
  UnsupportedFastModeError,
  ModelCatalogError as PiModelCatalogError,
  ProviderAuthError as PiProviderAuthError,
} from "../models/model-errors";

const nonEmptyBoundedString = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));

export const PiModel = Schema.Struct(
  Struct.omit(CatalogModel.fields, ["integration", "options", "defaults"]),
);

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

/** Plain provider context for memory compactions sharing the coordinator prefix. */
const CompletionChat = Schema.Struct({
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

const completionFields = {
  selection: ModelSelection,
  context: Schema.String.check(Schema.isMaxLength(262_144)),
  maximumOutputCharacters: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_000 })),
  /** Omit for lifecycle-cancelled work such as conversation memory catch-up. */
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120_000 })),
  ),
};

/** One-off utility work (titles, labels): Cake writes these short instructions itself. */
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

const CompletionFailureCategory = Schema.Literals([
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

export class PiModelCompletionError extends Schema.TaggedError<PiModelCompletionError>()(
  "PiModelCompletionError",
  { message: Schema.String, category: Schema.optionalKey(CompletionFailureCategory) },
) {}

export interface PiModel extends Schema.Schema.Type<typeof PiModel> {}
export type PiModelResolutionError = Exclude<
  typeof ModelResolutionError.Type,
  { readonly _tag: "PiModelCatalogError" }
>;

/** Most of these errors have a reason but no text. */
export const unusableModel = (error: PiModelResolutionError | ModelCatalogError): Error => {
  if (error._tag === "PiModelCatalogError") return error;
  const reasons = {
    UnknownPiModelError: "is not in the model list",
    UnauthenticatedPiModelError: "has no sign-in or API key",
    UnavailablePiModelError: "is not available",
    UnsupportedThinkingLevelError: "does not support the chosen thinking level",
    UnsupportedFastModeError: "has no fast mode",
  };
  return new Error(`the model ${error.provider}/${error.modelId} ${reasons[error._tag]}`);
};
