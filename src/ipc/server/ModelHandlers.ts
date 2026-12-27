import { Effect } from "effect";
import * as modelPresets from "../../domain/model-presets/modelPresets";
import {
  listIntegrationModels,
  modelDirectory,
} from "../../domain/model-preferences/integration-models";
import { planUsageSources } from "../../domain/model-preferences/plan-usage";
import { PlanUsages } from "../../services/integrations/PlanUsages";
import { TokenUsages } from "../../services/integrations/TokenUsages";
import { PiModels } from "../../services/pi/PiModels";
import { ModelRpc } from "../protocol/ModelRpc";
import { updateNonChatModelPreference } from "../../domain/model-preferences/non-chat-model-preferences";

export const modelHandlers = ModelRpc.of({
  "nonChatModels.list": () => Effect.flatMap(PiModels, (models) => models.listNonChat()),
  "nonChatModels.updatePreference": (input) => updateNonChatModelPreference(input),
  "models.list": () => modelDirectory(),
  "models.coordinatorList": () => modelDirectory("pi"),
  "models.refresh": () => Effect.asVoid(listIntegrationModels(undefined, true)),
  "planUsage.list": () => planUsageSources(),
  "planUsage.read": (request) => Effect.flatMap(PlanUsages, (usages) => usages.read(request)),
  "tokenUsage.read": (request) => Effect.flatMap(TokenUsages, (usages) => usages.read(request)),
  "modelPresets.list": () => modelPresets.list(),
  "modelPresets.readPrompt": ({ id }) => modelPresets.readPrompt(id),
  "modelPresets.create": (input) => modelPresets.create(input),
  "modelPresets.update": (input) => modelPresets.update(input),
  "modelPresets.reorder": (input) => modelPresets.reorder(input),
  "modelPresets.remove": ({ id }) => modelPresets.remove(id),
  "modelPresets.setDefault": ({ id }) => modelPresets.setDefault(id),
  "modelPresets.setTemporaryDefaults": ({ defaults }) =>
    modelPresets.setTemporaryDefaults(defaults),
  "modelPresets.resolve": ({ id }) => modelPresets.resolve(id),
});
