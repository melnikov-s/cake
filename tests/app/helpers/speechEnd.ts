import { Effect, Layer, ManagedRuntime } from "effect";
import { vi } from "vitest";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationData,
} from "../../../src/contracts/application/application-data";
import type {
  SpeechEndModel,
  SpeechEndQuestion,
} from "../../../src/contracts/dictation/speech-end";
import { PiModelCompletionError } from "../../../src/contracts/pi/model-data";
import { judgeSpeechEnd, speechEndStatus } from "../../../src/domain/dictation/speech-end";
import { SpeechEndHealth } from "../../../src/services/dictation/SpeechEndHealth";
import {
  makePiModelsLayer,
  type Classification,
  type ClassificationInput,
  type PiModelsAdapter,
} from "../../../src/services/pi/PiModels";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";

export const fixtureClassifier: SpeechEndModel = {
  kind: "classifier",
  provider: "fixture",
  modelId: "judge",
};
export const fixtureChatModel: SpeechEndModel = {
  kind: "chat",
  provider: "fixture",
  modelId: "talker",
  thinkingLevel: "off",
};

/** The real rules for verdicts and failures. Only the saved choice and the provider are fakes. */
export const speechEndLayer = (
  answers: Pick<PiModelsAdapter, "classify"> & Partial<Pick<PiModelsAdapter, "complete">>,
  model: () => SpeechEndModel | undefined = () => fixtureClassifier,
) =>
  Layer.mergeAll(
    SpeechEndHealth.layer,
    fakeApplicationState({
      snapshot: () => ({ ...defaultApplicationState(), speechEndModel: model() }),
    }),
    makePiModelsLayer({
      loadCatalog: () =>
        Effect.succeed([
          {
            provider: "fixture",
            providerName: "Fixture",
            id: "talker",
            name: "Talker",
            reasoning: false,
            supportedThinkingLevels: ["off"],
            fastMode: false,
            input: ["text"],
            authenticated: true,
            available: true,
            authTypes: ["api_key"],
          },
        ]),
      loadNonChatCatalog: () => Effect.succeed([]),
      refreshCatalog: () => Effect.void,
      login: () => Effect.void,
      logout: () => Effect.void,
      complete: () => Effect.die("Unexpected completion"),
      ...answers,
    }),
  );

/** `finished` is its probability. The rest goes to the choice, or else to "unsure". */
export const chosen = (choice: string, finished: number): Classification => ({
  choice,
  probabilities: {
    finished,
    unsure: choice === "unfinished" ? 0 : 1 - finished,
    unfinished: choice === "unfinished" ? 1 - finished : 0,
  },
});

/** `answer` is what the provider does with each question. A null `model` is off. */
export function speechEndFixture(
  answer: () => Promise<Classification>,
  model: SpeechEndModel | null = fixtureClassifier,
) {
  const provider = vi.fn((_input: ClassificationInput) => answer());
  const runtime = ManagedRuntime.make(
    speechEndLayer({
      classify: (input) =>
        Effect.tryPromise({
          try: () => provider(input),
          catch: (error) =>
            new PiModelCompletionError({
              message: error instanceof Error ? error.message : "The provider failed",
              category: "completion-failed",
            }),
        }),
    }),
  );
  const state: ApplicationData = {
    ...defaultApplicationState(),
    ...(model ? { speechEndModel: model } : null),
  };
  return {
    provider,
    state,
    asked: () => provider.mock.calls.map(([input]) => input.state.user),
    workspaces: {
      judgeSpeechEnd: (question: SpeechEndQuestion, options?: { signal?: AbortSignal }) =>
        runtime.runPromise(judgeSpeechEnd(question), options),
      speechEndStatus: () => runtime.runPromise(speechEndStatus()),
    },
  };
}
