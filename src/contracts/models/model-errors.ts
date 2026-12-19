import { Schema } from "effect";
import { ThinkingLevel } from "./catalog";

// Keep the existing RPC discriminants so current Pi workflows retain their precise diagnostics.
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

export class ModelCatalogError extends Schema.TaggedError<ModelCatalogError>()(
  "PiModelCatalogError",
  {
    operation: Schema.Literals(["load", "refresh"]),
    message: Schema.String,
  },
) {}

export class ProviderAuthError extends Schema.TaggedError<ProviderAuthError>()(
  "PiProviderAuthError",
  {
    operation: Schema.Literals(["login", "logout"]),
    provider: Schema.String,
    message: Schema.String,
  },
) {}

export const ModelResolutionError = Schema.Union([
  UnknownPiModelError,
  UnauthenticatedPiModelError,
  UnavailablePiModelError,
  UnsupportedThinkingLevelError,
  UnsupportedFastModeError,
  ModelCatalogError,
]);
