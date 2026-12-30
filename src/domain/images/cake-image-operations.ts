import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { CakeOperationOptions } from "../../contracts/agent/cake-operation-options";
import {
  GeneratedImageFile,
  ImageGenerationRequest,
} from "../../contracts/models/image-generation";
import { toJsonValue } from "../../utils/to-json-value";

export function createImageOperations(
  generate: NonNullable<CakeOperationOptions["generateImage"]>,
): CakeOperationDefinition[] {
  return [
    {
      command: "images.generate",
      topic: "images",
      summary: "Make an image from a text prompt",
      inputSchema: ImageGenerationRequest,
      outputSchema: GeneratedImageFile,
      examples: [{ input: { prompt: "A red sailing boat at sunset, flat illustration, 16:9" } }],
      result:
        "{path, markdown, mimeType, model}, and revisedPrompt if the provider changed the prompt. Put markdown in your reply to show the image: nothing is shown before that. path is the original file; copy it to use it elsewhere, and leave it in place.",
      guidance: [
        "Works in every session, whichever integration runs it. Without model, Cake uses the user's Preferred image model, or else Pi's only image model. If Pi has several, the error lists them: name one.",
        'Pass model as {integration, provider, modelId} if the user names one; without integration it is Pi\'s. settings.providers.list {"type":"image"} lists the models of all integrations that are on.',
        "Pi: the prompt goes to the model's provider, which bills each image. Codex: it goes to OpenAI through the user's own Codex sign-in, and each image uses their ChatGPT plan.",
        "Leave secrets and private details out of the prompt. Say size, shape, style and any text in it.",
        "One call makes one image and can take a few minutes. After an error, report it. Do not repeat a call or change to another integration without asking: each try can cost.",
      ],
      limitations: ["Text prompts only: it can't edit an image or use one as a reference."],
      execute: async (input, { signal }) =>
        toJsonValue(
          await generate(Schema.decodeUnknownSync(ImageGenerationRequest)(input), signal),
        ),
    },
  ];
}
