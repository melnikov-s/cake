import { Effect, Layer, Option } from "effect";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { PlanUsages } from "../../../src/services/integrations/PlanUsages";
import { TokenUsages } from "../../../src/services/integrations/TokenUsages";
import { GeneratedImages } from "../../../src/services/filesystem/GeneratedImages";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { makePiHistory } from "../../../src/services/pi/integration-history";
import { makePiModels as makeModelApi } from "../../../src/services/pi/integration-models";
import { makePiModels, PiModels } from "../../../src/services/pi/PiModels";
import { piSdkError } from "../../../src/services/pi/PiSdkError";

type Service = PiModels["Service"];

/** The real catalog logic over an empty provider catalog: nothing resolves or completes. */
const neutralPiModels = (): Service =>
  makePiModels({
    loadCatalog: () => Effect.succeed([]),
    loadNonChatCatalog: () => Effect.succeed([]),
    refreshCatalog: () => Effect.void,
    login: (provider) => Effect.fail(piSdkError("login")(`No fake provider ${provider}`)),
    logout: () => Effect.void,
    complete: () => Effect.fail(piSdkError("complete")("No fake provider can complete")),
  });

export const piModelRegistry = Layer.effect(
  IntegrationRegistry,
  Effect.gen(function* () {
    const sessions = yield* Effect.serviceOption(CakeSessionRuntimes);
    const models = yield* makeModelApi(
      Option.isSome(sessions) ? sessions.value : { refreshModels: () => Effect.void },
    );
    return makeIntegrationRegistry({
      id: "pi",
      name: "Pi",
      models,
      history: makePiHistory(yield* Effect.context<never>()),
      open: async () => {
        throw new Error("Model-only fixture cannot open sessions");
      },
    });
  }),
);

export const withPiModelRegistry = <R, E, I>(layer: Layer.Layer<R | PiModels, E, I>) =>
  // Each fixture must capture its own model overrides, even when composed with a default fake.
  Layer.fresh(piModelRegistry).pipe(
    // No fixture reads the plan usage or the transcripts of the person who runs the tests.
    Layer.merge(Layer.mock(PlanUsages, {})),
    Layer.merge(Layer.mock(TokenUsages, {})),
    // No fixture saves an image in the Cake home of that person.
    Layer.merge(Layer.mock(GeneratedImages, {})),
    Layer.provideMerge(layer),
  );

export const fakePiModels = (overrides: Partial<Service> = {}) =>
  withPiModelRegistry(
    Layer.sync(PiModels, () => PiModels.of({ ...neutralPiModels(), ...overrides })),
  );
