import { Schema } from "effect";
import type {
  IntegrationCatalog,
  IntegrationModels,
  ModelSelection,
} from "../../../../integration-sdk";
import { startCodex, type CodexServer } from "../../codex-server";

export const provider = "openai";
const sandboxChoices = ["danger-full-access", "workspace-write", "read-only"] as const;

export function sandbox(model: ModelSelection | undefined, readOnly?: boolean) {
  if (readOnly) return "read-only";
  const selected = model?.options?.sandbox;
  if (selected === undefined) return "danger-full-access";
  if (!Schema.is(Schema.Literals(sandboxChoices))(selected))
    throw new Error("Unknown Codex sandbox. Choose a sandbox from the model settings.");
  return selected;
}

const Account = Schema.Struct({
  account: Schema.NullOr(
    Schema.Struct({
      type: Schema.String,
      planType: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
const Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      model: Schema.NonEmptyString,
      displayName: Schema.String,
      isDefault: Schema.Boolean,
      inputModalities: Schema.optionalKey(Schema.Array(Schema.String)),
      defaultReasoningEffort: Schema.String,
      supportedReasoningEfforts: Schema.Array(Schema.Struct({ reasoningEffort: Schema.String })),
    }),
  ),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** The v2 protocol is experimental. 0.180 is the first family verified with dynamic tools,
 * clientUserMessageId, paginated history and imageGeneration. Usage works on older versions. */
export async function signedIn(server: CodexServer) {
  const version = /\/(\d+)\.(\d+)\.\d+/.exec(server.userAgent);
  if (!version || (Number(version[1]) === 0 && Number(version[2]) < 180))
    throw new Error(
      "Update Codex or ChatGPT. Cake needs Codex 0.180.0 (including alpha) or later.",
    );
  const { account } = await server.request("account/read", Account, { refreshToken: false });
  if (!account)
    throw new Error("Codex is signed out. Run codex login in Terminal, then try again.");
  return account;
}

async function catalog(
  env: NodeJS.ProcessEnv,
  signal = new AbortController().signal,
): Promise<IntegrationCatalog> {
  const server = await startCodex(env, signal, { session: {} });
  try {
    const account = await signedIn(server);
    const entries: (typeof Models.Type.data)[number][] = [];
    let cursor: string | null | undefined;
    do {
      const page = await server.request("model/list", Models, { ...(cursor ? { cursor } : null) });
      entries.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    const models = entries.map((entry) => ({
      provider,
      id: entry.model,
      name: entry.displayName || entry.model,
      input: entry.inputModalities?.includes("image")
        ? (["text", "image"] as const)
        : (["text"] as const),
      reasoning: entry.supportedReasoningEfforts.length > 0,
      options: [
        ...(entry.supportedReasoningEfforts.length
          ? [
              {
                id: "effort",
                label: "Effort",
                type: "select" as const,
                default: entry.defaultReasoningEffort,
                choices: entry.supportedReasoningEfforts.map((x) => x.reasoningEffort),
              },
            ]
          : []),
        {
          id: "sandbox",
          label: "Command sandbox",
          type: "select" as const,
          choices: sandboxChoices,
          default: "danger-full-access",
        },
      ],
    }));
    const defaultModel = entries.find((entry) => entry.isDefault)?.model;
    return {
      providers: [
        {
          id: provider,
          name: "OpenAI",
          authenticated: true,
          authLabel:
            account.type === "apiKey"
              ? "Codex API key"
              : `ChatGPT${account.planType ? " · " + account.planType : ""}`,
        },
      ],
      models,
      ...(defaultModel ? { defaults: { provider, modelId: defaultModel } } : null),
    };
  } finally {
    await server.close();
  }
}

export function codexModels(env: NodeJS.ProcessEnv): IntegrationModels {
  return {
    catalog: (request) => catalog(env, request?.signal),
    async validate(selection, signal, known) {
      const { modelId, options } = selection;
      const list = known ?? (await catalog(env, signal));
      const model = list.models.find((model) => model.id === (modelId ?? list.defaults?.modelId));
      if (!model || (selection.provider && selection.provider !== provider))
        throw new Error(
          `Codex doesn’t offer ${modelId ?? "a default model"}. Choose another model.`,
        );
      if (
        options?.effort !== undefined &&
        !model.options
          ?.find((option) => option.id === "effort")
          ?.choices?.some((choice) => choice === options.effort)
      )
        throw new Error(`${model.name} doesn’t support that effort level.`);
      sandbox(selection);
    },
    inherit: async (parent) => parent,
  };
}
