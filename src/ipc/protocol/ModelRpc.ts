import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  DefaultModelPresetNotFoundError,
  DuplicateModelPresetIdError,
  ModelPresetCreateInput,
  ModelPresetLimitError,
  ModelPresetNotFoundError,
  ModelPresetOrderInput,
  ModelPresetProjection,
  ModelPresetPrompt,
  ModelPresetUpdateInput,
  TemporaryModelDefaultsInput,
  ModelPresetValidationError,
} from "../../contracts/model-presets/model-preset-data";
import { NonChatModel } from "../../contracts/models/non-chat-model-catalog";
import { ModelSelection, ModelDirectory } from "../../contracts/models/catalog";
import { PlanUsage, PlanUsageRequest, PlanUsageSource } from "../../contracts/models/plan-usage";
import {
  TokenUsageError,
  TokenUsageReport,
  TokenUsageRequest,
} from "../../contracts/models/token-usage";
import { ModelCatalogError, ModelResolutionError } from "../../contracts/models/model-errors";
import {
  ApplicationEncodeError,
  ApplicationWriteError,
} from "../../contracts/storage/application-storage-errors";

import {
  NonChatModelPreferences,
  NonChatModelPreferenceUpdate,
} from "../../contracts/models/non-chat-model-data";

const ModelPresetMutationError = Schema.Union([
  ModelPresetValidationError,
  ModelPresetNotFoundError,
  DefaultModelPresetNotFoundError,
  DuplicateModelPresetIdError,
  ModelPresetLimitError,
  ApplicationEncodeError,
  ApplicationWriteError,
]);

export const ModelRpc = RpcGroup.make(
  Rpc.make("nonChatModels.list", {
    success: Schema.Array(NonChatModel),
    error: ModelCatalogError,
  }),
  Rpc.make("nonChatModels.updatePreference", {
    payload: NonChatModelPreferenceUpdate,
    success: NonChatModelPreferences,
    error: Schema.Union([ApplicationEncodeError, ApplicationWriteError]),
  }),
  Rpc.make("models.list", {
    success: ModelDirectory,
    error: ModelCatalogError,
  }),
  Rpc.make("models.coordinatorList", {
    success: ModelDirectory,
    error: ModelCatalogError,
  }),
  Rpc.make("models.refresh", { error: ModelCatalogError }),
  Rpc.make("planUsage.list", {
    success: Schema.Array(PlanUsageSource),
    error: ModelCatalogError,
  }),
  Rpc.make("planUsage.read", { payload: PlanUsageRequest, success: PlanUsage }),
  Rpc.make("tokenUsage.read", {
    payload: TokenUsageRequest,
    success: TokenUsageReport,
    error: TokenUsageError,
  }),
  Rpc.make("modelPresets.list", { success: ModelPresetProjection }),
  Rpc.make("modelPresets.readPrompt", {
    payload: { id: Schema.String.check(Schema.isUUID(4)) },
    success: ModelPresetPrompt,
    error: Schema.Union([ModelPresetNotFoundError, ModelPresetValidationError]),
  }),
  Rpc.make("modelPresets.create", {
    payload: ModelPresetCreateInput,
    success: ModelPresetProjection,
    error: ModelPresetMutationError,
  }),
  Rpc.make("modelPresets.update", {
    payload: ModelPresetUpdateInput,
    success: ModelPresetProjection,
    error: ModelPresetMutationError,
  }),
  Rpc.make("modelPresets.reorder", {
    payload: ModelPresetOrderInput,
    success: ModelPresetProjection,
    error: ModelPresetMutationError,
  }),
  Rpc.make("modelPresets.remove", {
    payload: { id: Schema.String.check(Schema.isUUID(4)) },
    success: ModelPresetProjection,
    error: ModelPresetMutationError,
  }),
  Rpc.make("modelPresets.setDefault", {
    payload: { id: Schema.optional(Schema.String.check(Schema.isUUID(4))) },
    success: ModelPresetProjection,
    error: ModelPresetMutationError,
  }),
  Rpc.make("modelPresets.setTemporaryDefaults", {
    payload: TemporaryModelDefaultsInput,
    success: ModelPresetProjection,
    error: ModelPresetMutationError,
  }),
  Rpc.make("modelPresets.resolve", {
    payload: { id: Schema.String.check(Schema.isUUID(4)) },
    success: ModelSelection,
    error: Schema.Union([ModelPresetNotFoundError, ModelResolutionError]),
  }),
);
