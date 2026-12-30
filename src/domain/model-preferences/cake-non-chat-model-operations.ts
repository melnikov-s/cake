import { Schema } from "effect";
import {
  NonChatModelReference,
  NonChatModelType,
  type NonChatModelPreferences,
} from "../../contracts/models/non-chat-model-data";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";

const selectionInput = Schema.Struct({
  type: NonChatModelType,
  requested: Schema.optionalKey(NonChatModelReference),
});
const selectionOutput = Schema.Struct({
  type: NonChatModelType,
  source: Schema.Literals(["requested", "preference", "agent"]),
  model: Schema.NullOr(
    Schema.Struct({
      provider: NonChatModelReference.fields.provider,
      id: NonChatModelReference.fields.modelId,
    }),
  ),
});

/** Selection only: execution and request-time credentials remain Pi's native codemode responsibility. */
export function createCakeNonChatModelOperations(
  readPreferences: () => NonChatModelPreferences,
  runtime: {
    getAvailableOfType(
      type: typeof NonChatModelType.Type,
      provider: undefined,
      options: { signal: AbortSignal },
    ): Promise<ReadonlyArray<{ provider: string; id: string }>>;
  },
): CakeOperationDefinition[] {
  return [
    {
      command: "models.select-non-chat",
      topic: "models",
      summary: "Select image/classifier model",
      inputSchema: selectionInput,
      outputSchema: selectionOutput,
      examples: [
        { input: { type: "image" } },
        {
          input: { type: "classifier", requested: { provider: "typesafe", modelId: "jev-latest" } },
        },
      ],
      result:
        "Structured {type, source, model}; model is {provider,id}, or null when no preference lets the agent choose. Unavailable references fail explicitly.",
      guidance: [
        "To make an image from text, use images.generate. This is for codemode, such as for reference images. It fails if the user's image model isn't Pi's.",
        "Codemode: use result.model from models.select-non-chat with generateImages or classify. Inspect errors before substitution.",
        "Pass requested {provider,modelId} when the user explicitly asks for a model; it overrides the preference. A preference is not a restriction.",
        "When model is null, choose from native models.getAvailableOfType(type). If selection fails, report unavailable credentials/model and ask the user before substituting another billed model.",
      ],
      limitations: [
        "Does not execute a model, enable tools, classify in the background, or select a chat model.",
      ],
      async execute(input, context) {
        const decoded = await Schema.decodeUnknownPromise(selectionInput)(input);
        const reference = decoded.requested ?? readPreferences()[decoded.type];
        if (!reference) return { type: decoded.type, source: "agent", model: null };
        if ((reference.integration ?? "pi") !== "pi")
          throw new Error(
            `The ${decoded.requested ? "requested" : "preferred"} ${decoded.type} model belongs to ${reference.integration}, and codemode runs only Pi's models. For an image from text, use images.generate. No substitution was made.`,
          );
        const available = await runtime.getAvailableOfType(decoded.type, undefined, {
          signal: context.signal,
        });
        if (
          !available.some(
            (model) => model.provider === reference.provider && model.id === reference.modelId,
          )
        )
          throw new Error(
            `${decoded.requested ? "Requested" : "Preferred"} ${decoded.type} model ${reference.provider}/${reference.modelId} is unavailable in this session. Check provider credentials or choose another model; no substitution was made.`,
          );
        return {
          type: decoded.type,
          source: decoded.requested ? "requested" : "preference",
          model: { provider: reference.provider, id: reference.modelId },
        };
      },
    },
  ];
}
