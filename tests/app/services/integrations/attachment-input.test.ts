import { it } from "@effect/vitest";
import { describe, expect } from "vitest";
import { Effect, Layer, Scope } from "effect";
import type {
  CakeIntegration,
  IntegrationCapabilities,
  IntegrationCatalog,
  IntegrationInput,
  IntegrationSnapshot,
} from "../../../../src/integration-sdk";
import type {
  Attachment,
  ChatConfiguration,
} from "../../../../src/contracts/conversations/session-contract";
import {
  imageInputUnsupportedMessage,
  modelAcceptsImages,
} from "../../../../src/contracts/models/model-input";
import { openIntegrationSession } from "../../../../src/services/integrations/session";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { options } from "../../helpers/piRuntimeFixture";

const textModel = { provider: "acme", id: "text", name: "Text", input: ["text"] as const };
const visionModel = {
  provider: "acme",
  id: "vision",
  name: "Vision",
  input: ["text", "image"] as const,
};
const text = { kind: "text" as const, name: "notes.txt", text: "notes" };
const file = { kind: "file" as const, name: "report.md", path: "/project/report.md" };
const image = { kind: "image" as const, name: "shot.png", mimeType: "image/png", data: "iVBORw0K" };
const storage = Layer.mock(SessionBindingStorage, {
  get: () => Effect.succeed(undefined),
  updateMetadata: () => Effect.void,
});

describe("modelAcceptsImages", () => {
  const catalog = { models: [textModel, visionModel] };
  it("uses the chosen model, then the default, then every catalog model", () => {
    expect(modelAcceptsImages(catalog, { provider: "acme", modelId: "text" })).toBe(false);
    expect(modelAcceptsImages(catalog, { provider: "acme", modelId: "vision" })).toBe(true);
    const integrationDefault = { provider: "", modelId: "" };
    expect(
      modelAcceptsImages(
        { ...catalog, defaults: { provider: "acme", modelId: "vision" } },
        integrationDefault,
      ),
    ).toBe(true);
    expect(
      modelAcceptsImages(
        { ...catalog, defaults: { provider: "acme", modelId: "text" } },
        integrationDefault,
      ),
    ).toBe(false);
    // With no declared default the integration may pick any model.
    expect(modelAcceptsImages(catalog, integrationDefault)).toBe(false);
    expect(modelAcceptsImages({ models: [visionModel] }, integrationDefault)).toBe(true);
    // Omitted input means text only.
    expect(modelAcceptsImages({ models: [{ provider: "acme", id: "plain" }] })).toBe(false);
  });

  it("gives no evidence without a catalog model to check", () => {
    expect(modelAcceptsImages({ models: [] })).toBeUndefined();
    expect(modelAcceptsImages(catalog, { provider: "acme", modelId: "missing" })).toBeUndefined();
  });
});

const configured = (provider: string, modelId: string): ChatConfiguration => ({
  integration: "acme",
  provider,
  modelId,
  thinkingLevel: "off",
  fastMode: false,
});

const open = (input: {
  capabilities: IntegrationCapabilities;
  catalog?: IntegrationCatalog;
  configuration?: ChatConfiguration;
  model?: IntegrationSnapshot["model"];
  integrationId?: string;
}) =>
  Effect.gen(function* () {
    const accepted: IntegrationInput[] = [];
    const id = input.integrationId ?? "acme";
    const integration: CakeIntegration = {
      id,
      name: "Acme",
      capabilities: input.capabilities,
      ...(input.catalog ? { models: { catalog: async () => input.catalog! } } : null),
      async open() {
        return {
          snapshot: async () => ({
            messages: [],
            streaming: false,
            ...(input.model ? { model: input.model } : null),
          }),
          async submit(value) {
            accepted.push(value);
          },
          async stop() {},
          async close() {},
        };
      },
    };
    const { handle } = yield* openIntegrationSession({
      integration,
      binding: { sessionId: "session-1", integrationId: id, nativeRef: "native" },
      storage: yield* SessionBindingStorage,
      cleanupScope: yield* Scope.Scope,
      host: { resources: async () => ({ instructions: "test" }) },
      options: options(input.configuration ? { initialConfiguration: input.configuration } : {}),
    });
    const send = (attachments: Attachment[]) =>
      handle.prompt("look", attachments).pipe(
        Effect.as("accepted" as const),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
    return { send, accepted };
  });

describe("integration image attachment admission", () => {
  it.effect("a text-only model accepts text and file attachments but rejects images", () =>
    Effect.gen(function* () {
      const { send, accepted } = yield* open({
        capabilities: { attachments: true },
        catalog: { providers: [], models: [textModel, visionModel] },
        configuration: configured("acme", "text"),
      });
      expect(yield* send([text, file])).toBe("accepted");
      expect(yield* send([text, image])).toBe(imageInputUnsupportedMessage);
      expect(accepted.map((value) => value.attachments?.map((item) => item.kind))).toEqual([
        ["text", "file"],
      ]);
    }).pipe(Effect.provide(storage)),
  );

  it.effect("an image model accepts text, file and image attachments", () =>
    Effect.gen(function* () {
      const { send, accepted } = yield* open({
        capabilities: { attachments: true },
        catalog: { providers: [], models: [textModel, visionModel] },
        configuration: configured("acme", "vision"),
      });
      expect(yield* send([text, file, image])).toBe("accepted");
      expect(accepted).toHaveLength(1);
    }).pipe(Effect.provide(storage)),
  );

  it.effect("the integration default resolves image input from the catalog default", () =>
    Effect.gen(function* () {
      const models = [textModel, visionModel];
      const vision = yield* open({
        capabilities: { attachments: true },
        catalog: { providers: [], models, defaults: { provider: "acme", modelId: "vision" } },
        configuration: configured("", ""),
      });
      expect(yield* vision.send([image])).toBe("accepted");
      const text = yield* open({
        capabilities: { attachments: true },
        catalog: { providers: [], models, defaults: { provider: "acme", modelId: "text" } },
        configuration: configured("", ""),
      });
      expect(yield* text.send([image])).toBe(imageInputUnsupportedMessage);
      // No default: the model the integration reports, else every catalog model, decides.
      const reported = yield* open({
        capabilities: { attachments: true },
        catalog: { providers: [], models },
        model: { provider: "acme", modelId: "vision" },
      });
      expect(yield* reported.send([image])).toBe("accepted");
      const any = yield* open({
        capabilities: { attachments: true },
        catalog: { providers: [], models },
      });
      expect(yield* any.send([image])).toBe(imageInputUnsupportedMessage);
    }).pipe(Effect.provide(storage)),
  );

  it.effect("without the attachments capability every attachment is rejected", () =>
    Effect.gen(function* () {
      const { send, accepted } = yield* open({
        capabilities: {},
        catalog: { providers: [], models: [visionModel] },
        configuration: configured("acme", "vision"),
      });
      expect(yield* send([text])).toMatch(/does not support attachments/);
      expect(yield* send([image])).toMatch(/does not support attachments/);
      expect(accepted).toEqual([]);
    }).pipe(Effect.provide(storage)),
  );

  it.effect("Pi and catalog-less integrations keep capability-only gating", () =>
    Effect.gen(function* () {
      const pi = yield* open({
        integrationId: "pi",
        capabilities: { attachments: true },
        catalog: { providers: [], models: [textModel] },
      });
      expect(yield* pi.send([image])).toBe("accepted");
      const uncataloged = yield* open({ capabilities: { attachments: true } });
      expect(yield* uncataloged.send([image])).toBe("accepted");
    }).pipe(Effect.provide(storage)),
  );
});
