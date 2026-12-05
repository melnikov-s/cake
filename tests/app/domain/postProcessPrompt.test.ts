import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { expect } from "vitest";
import {
  ApplicationState,
  defaultApplicationState,
} from "../../../src/contracts/application/application-data";
import { serializeModelReference } from "../../../src/contracts/model-presets/model-reference";
import { postProcessPrompt } from "../../../src/domain/application/postProcessPrompt";
import {
  PiModelCompletionError,
  UtilityCompletionInput,
} from "../../../src/contracts/pi/model-data";
import type { PiModels } from "../../../src/services/pi/PiModels";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakePiModels } from "../../helpers/fakes/piModels";

const utilityModel = { provider: "fixture", modelId: "utility", thinkingLevel: "off" as const };

const processPrompt = (
  text: string,
  complete: PiModels["Service"]["complete"],
  configured = true,
) =>
  postProcessPrompt(text).pipe(
    Effect.provide(
      Layer.merge(
        fakeApplicationState({
          snapshot: () => ({
            ...defaultApplicationState(),
            dictationCleanupMinimumCharacters: 500,
            ...(configured ? { utilityModel } : {}),
          }),
        }),
        fakePiModels({
          complete: (input) => complete(Schema.decodeUnknownSync(UtilityCompletionInput)(input)),
        }),
      ),
    ),
  );

it("leaves post-processing off for application state saved before the preference existed", () => {
  const { postProcessPromptsOnSend, ...saved } = defaultApplicationState();
  expect(postProcessPromptsOnSend).toBe(false);
  expect(Schema.decodeUnknownSync(ApplicationState)(saved).postProcessPromptsOnSend).toBe(false);
});

it.effect("sends the whole prompt as data to the utility model with no speech minimum", () =>
  processPrompt("hi", (input) => {
    expect(input.selection).toEqual({ ...utilityModel, fastMode: false });
    expect(input.context).toBe(JSON.stringify({ prompt: "hi" }));
    expect(input.instructions).toContain("Do not summarize");
    return Effect.succeed('{"text":"Hi!"}');
  }).pipe(Effect.tap((result) => Effect.sync(() => expect(result).toEqual({ text: "Hi!" })))),
);

const model = serializeModelReference({ ...utilityModel, fastMode: false });
const literal = `quote "don’t change this" in \`a = 1\` @"file name.ts" [session](cake://session/demo) ${model}\n> exact quote`;
const raw = `please ${literal}`;
it.effect.each([
  [JSON.stringify({ text: `Please ${literal}` }), `Please ${literal}`],
  [JSON.stringify({ text: raw.replace("a = 1", "a = 2") }), raw],
  [JSON.stringify({ text: raw.replace("don’t", "do") }), raw],
  [JSON.stringify({ text: raw.replace('@"file name.ts"', "@other.ts") }), raw],
  [JSON.stringify({ text: raw.replace("cake://session/demo", "cake://session/other") }), raw],
  [JSON.stringify({ text: raw.replace("<cake-model>", "<model>") }), raw],
  [JSON.stringify({ text: raw.replace("> exact quote", "> edited quote") }), raw],
  [JSON.stringify({ text: raw + "\n@new.ts" }), raw],
  ['{"text":"/compact"}', raw],
  ['{"text":"  "}', raw],
  ["invalid JSON", raw],
] as const)(
  "accepts only usable rewrites preserving code, quotes and references (%j)",
  ([output, expected]) =>
    Effect.gen(function* () {
      expect(yield* processPrompt(raw, () => Effect.succeed(output))).toEqual({
        text: expected,
      });
    }),
);

it.effect("uses raw text without tools on missing model configuration or on provider failure", () =>
  Effect.gen(function* () {
    const text = "Keep raw";
    expect(yield* processPrompt(text, () => Effect.die("Unexpected call"), false)).toEqual({
      text,
    });
    expect(
      yield* processPrompt(text, () =>
        Effect.fail(new PiModelCompletionError({ message: "Unavailable" })),
      ),
    ).toEqual({ text });
  }),
);
