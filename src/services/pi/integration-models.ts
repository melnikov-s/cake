import { Effect, Schema } from "effect";
import { ThinkingLevel, catalogRows } from "../../contracts/models/catalog";
import type {
  IntegrationCatalog,
  IntegrationImages,
  IntegrationModels,
  IntegrationProvider,
} from "../../integration-sdk";
import type { CakeSessionRuntimes } from "../integrations/CakeSessionRuntimes";
import { PiModels } from "./PiModels";
import { runInOperationWith } from "../../utils/promise-operation";

/** Capturing the service opens neither the model runtime nor provider credentials. */
export const makePiModels = Effect.fn("Pi.integrationModels")(function* (
  native: Pick<CakeSessionRuntimes["Service"], "refreshModels">,
) {
  const pi = yield* PiModels;
  const run = runInOperationWith(yield* Effect.context<never>());
  const catalog = Effect.fn("Pi.integrationCatalog")(function* (refresh: boolean) {
    // Pi commits shards independently; rehydrate open sessions even on partial failure/cancel.
    if (refresh) yield* pi.refreshCatalog().pipe(Effect.onExit(() => native.refreshModels()));
    const rows = yield* pi.list();
    const providers = new Map<string, IntegrationProvider>();
    const models = rows.map((row) => {
      providers.set(row.provider, {
        id: row.provider,
        name: row.providerName,
        authenticated: row.authenticated,
        authTypes: row.authTypes,
        ...(row.authSource ? { authSource: row.authSource } : null),
        ...(row.authLabel ? { authLabel: row.authLabel } : null),
      });
      return {
        provider: row.provider,
        id: row.id,
        name: row.name,
        available: row.available,
        reasoning: row.reasoning,
        input: row.input,
        options: [
          {
            id: "thinkingLevel",
            label: "Thinking",
            type: "select" as const,
            choices: row.supportedThinkingLevels,
          },
          ...(row.fastMode
            ? [{ id: "fastMode", label: "Fast", type: "boolean" as const, default: false }]
            : []),
        ],
      };
    });
    const defaults = pi.defaults ? yield* pi.defaults() : undefined;
    return {
      providers: [...providers.values()],
      models,
      ...(defaults ? { defaults } : null),
    } satisfies IntegrationCatalog;
  });
  const api: IntegrationModels = {
    catalog: (request) => run(catalog(!!request?.refresh), { signal: request?.signal }),
    async validate({ provider, modelId, options }, signal, snapshot) {
      const thinkingLevel = options?.thinkingLevel ?? "off";
      const fastMode = options?.fastMode ?? false;
      if (
        !provider ||
        !modelId ||
        !Schema.is(ThinkingLevel)(thinkingLevel) ||
        !Schema.is(Schema.Boolean)(fastMode)
      )
        throw new Error("Choose a Pi model and supported thinking level.");
      await run(
        pi.resolve(
          { provider, modelId, thinkingLevel, fastMode },
          snapshot ? catalogRows("pi", snapshot) : undefined,
        ),
        {
          signal,
        },
      );
    },
    async authenticate({ provider, action, authType, interaction, signal }) {
      if (action === "login" && (!interaction || !authType))
        throw new Error("Interactive login required");
      await run(
        action === "login" && authType && interaction
          ? pi.login(provider, authType, interaction)
          : pi.logout(provider),
        { signal },
      );
      await run(native.refreshModels());
    },
    inherit: async (selection) => selection,
  };
  return api;
});

/** Pi's image models, with the sign-ins and API keys that the user gave Pi. */
export const makePiImages = Effect.fn("Pi.integrationImages")(function* () {
  const pi = yield* PiModels;
  const run = runInOperationWith(yield* Effect.context<never>());
  const list = Effect.fn("Pi.imageModels")(function* () {
    return (yield* pi.listNonChat())
      .filter(({ type }) => type === "image")
      .map(({ provider, providerName, id, name, available }) => ({
        provider,
        id,
        name,
        terms: `Prompts go to ${providerName}, which bills each image.`,
        ...(available
          ? null
          : {
              unavailable: `It needs a sign-in or API key for ${providerName} in Settings → Images.`,
            }),
      }));
  });
  return {
    list: (request) => run(list(), { signal: request?.signal }),
    generate: ({ provider, model, prompt, signal }) =>
      run(pi.generateImage({ provider, modelId: model }, prompt), { signal }),
  } satisfies IntegrationImages;
});
