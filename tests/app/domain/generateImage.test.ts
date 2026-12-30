import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, Layer } from "effect";
import { expect, vi } from "vitest";
import { createCakeNonChatModelOperations } from "../../../src/domain/model-preferences/cake-non-chat-model-operations";
import { generateImage, ImageGenerationWait } from "../../../src/domain/images/generateImage";
import { makeGeneratedImagesLive } from "../../../src/services/filesystem/GeneratedImages";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { temporaryRoot } from "../helpers/integrationSession";

/** An integration that never finishes an image. */
const stuck = Effect.gen(function* () {
  const asked: AbortSignal[] = [];
  const registry = makeIntegrationRegistry({
    id: "pi",
    name: "Pi",
    open: () => Promise.reject(new Error("unused")),
    images: {
      list: async () => [{ provider: "studio", id: "oil", name: "Oil" }],
      generate: ({ signal }) => {
        asked.push(signal);
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("Aborted"))),
        );
      },
    },
  });
  const layer = Layer.mergeAll(
    Layer.succeed(IntegrationRegistry, registry),
    fakeApplicationState(),
    makeGeneratedImagesLive(yield* temporaryRoot),
  );
  return { asked, make: generateImage({ prompt: "A boat" }).pipe(Effect.provide(layer)) };
});

it.live("stops the request when it takes too long, and does not repeat it", () =>
  Effect.gen(function* () {
    const { asked, make } = yield* stuck;
    const error = yield* make.pipe(
      Effect.provideService(ImageGenerationWait, Duration.millis(50)),
      Effect.flip,
    );
    expect(error.message).toMatch(/No image after .*Cake stopped the request/);
    expect(asked.map(({ aborted }) => aborted)).toEqual([true]);
  }),
);

it.live("stops the request when the agent is stopped", () =>
  Effect.gen(function* () {
    const { asked, make } = yield* stuck;
    const running = yield* Effect.forkChild(make);
    yield* Effect.promise(() => expect.poll(() => asked.length).toBe(1));
    yield* Fiber.interrupt(running);
    expect(asked.map(({ aborted }) => aborted)).toEqual([true]);
  }),
);

it("codemode refuses a preferred model that isn't Pi's, instead of choosing another", async () => {
  const listed = vi.fn(async () => [{ provider: "openai", id: "image-generation" }]);
  const [select] = createCakeNonChatModelOperations(
    () => ({
      image: { integration: "cake.codex", provider: "openai", modelId: "image-generation" },
    }),
    { getAvailableOfType: listed },
  );
  const { signal } = new AbortController();
  await expect(
    Promise.resolve(select!.execute({ type: "image" }, { signal } as never)),
  ).rejects.toThrow(/belongs to cake\.codex.*use images\.generate/);
  expect(listed).not.toHaveBeenCalled();
});
