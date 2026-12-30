import { Context, Duration, Effect } from "effect";
import {
  ImageGenerationError,
  type GeneratedImageFile,
  type ImageGenerationRequest,
} from "../../contracts/models/image-generation";
import type { NonChatModelReference } from "../../contracts/models/non-chat-model-data";
import { GeneratedImages } from "../../services/filesystem/GeneratedImages";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { listImageModels, readImageSource } from "./imageModels";

/** Cake ends a command after 5 minutes. This ends the request before that, with its own words. */
export const ImageGenerationWait = Context.Reference<Duration.Duration>(
  "cake/domain/images/ImageGenerationWait",
  { defaultValue: () => Duration.seconds(270) },
);

const failed = (message: string) => new ImageGenerationError({ message });
const because = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const reference = (model: {
  readonly integration: string;
  readonly provider: string;
  readonly id: string;
}): NonChatModelReference => ({
  integration: model.integration,
  provider: model.provider,
  modelId: model.id,
});

/** The integration that a choice names. One that is off or was removed says so itself. */
const findSource = Effect.fn("Images.findSource")(function* (id: string) {
  const registry = yield* IntegrationRegistry;
  const source = (yield* registry.imageSources()).find((entry) => entry.id === id);
  if (source) return source;
  if (!(yield* registry.has(id)))
    return yield* registry.get(id).pipe(
      Effect.mapError(({ message }) => failed(message)),
      Effect.andThen(failed(`There is no integration ${id}.`)),
    );
  const name = yield* registry.get(id).pipe(
    Effect.map((integration) => integration.name),
    Effect.orElseSucceed(() => id),
  );
  return yield* failed(`${name} has no image models.`);
});

/** Without a chosen model, Pi makes the image: with its only usable model, or the one the agent names. */
const findModel = Effect.fn("Images.findModel")(function* (
  chosen: NonChatModelReference | undefined,
) {
  const source = yield* findSource(chosen?.integration ?? "pi");
  const models = yield* readImageSource(source).pipe(
    Effect.mapError((error) => failed(`${source.name}: ${error.message}`)),
  );
  const own = (model: (typeof models)[number]) => ({ ...model, integration: source.id });
  if (!chosen) {
    const usable = models.filter((model) => model.unavailable === undefined);
    const [model] = usable;
    if (!model)
      return yield* failed(
        `The user chose no image model, and ${source.name} has none that is set up. The user can add a provider in Settings → Images.`,
      );
    if (usable.length > 1)
      return yield* failed(
        `The user chose no image model, and ${source.name} has several. Call again with one of them as model: ${usable
          .slice(0, 12)
          .map((entry) => JSON.stringify(reference(own(entry))))
          .join(
            ", ",
          )}${usable.length > 12 ? `, and ${usable.length - 12} more in settings.providers.list {"type":"image"}` : ""}.`,
      );
    return { source, model: own(model) };
  }
  const model = models.find(
    ({ provider, id }) => provider === chosen.provider && id === chosen.modelId,
  );
  if (!model)
    return yield* failed(`${source.name} has no image model ${chosen.provider}/${chosen.modelId}.`);
  if (model.unavailable)
    return yield* failed(`${source.name}, ${model.name}: ${model.unavailable}`);
  return { source, model: own(model) };
});

/** Another integration bills differently, so only the user may switch to it. */
const others = Effect.fn("Images.others")(function* (failedIntegration: string) {
  const usable = (yield* listImageModels(({ id }) => id !== failedIntegration)).filter(
    (model) => model.unavailable === undefined,
  );
  const names = [...Map.groupBy(usable, (model) => model.integrationName)].map(
    ([name, [first, ...more]]) =>
      `${name}${first ? `, with ${JSON.stringify(reference(first))}` : ""}${more.length ? ` or ${more.length} other models` : ""}`,
  );
  return names.length
    ? `Cake did not switch to another integration. These can make images: ${names.join("; ")}. Ask the user before you use one.`
    : "No other integration that is on can make images.";
});

/** Makes one image and keeps it. Never repeats a request or changes to another integration. */
export const generateImage = Effect.fn("Images.generate")(function* ({
  prompt,
  model: requested,
}: ImageGenerationRequest) {
  const chosen = requested ?? (yield* ApplicationState).snapshot().nonChatModelPreferences?.image;
  const images = yield* GeneratedImages;
  yield* images.prepare();
  const wait = yield* ImageGenerationWait;
  const { image, model } = yield* Effect.gen(function* () {
    const { source, model } = yield* findModel(chosen);
    const image = yield* Effect.tryPromise({
      try: (signal) =>
        source.images.generate({ provider: model.provider, model: model.id, prompt, signal }),
      catch: (cause) => failed(`${source.name} made no image: ${because(cause)}`),
    });
    return { image, model: reference(model) };
  }).pipe(
    Effect.catch((error) =>
      Effect.flatMap(others(chosen?.integration ?? "pi"), (text) =>
        Effect.fail(failed(`${error.message} ${text}`)),
      ),
    ),
    Effect.timeoutOrElse({
      duration: wait,
      orElse: () =>
        Effect.fail(
          failed(
            `No image after ${Duration.format(wait)}, so Cake stopped the request. It can still count against the user’s plan or bill. Do not repeat it without asking.`,
          ),
        ),
    }),
  );
  const path = yield* images.save(image);
  return {
    path,
    markdown: `![Generated image](${encodeURI(path)})`,
    mimeType: image.mimeType,
    model,
    ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : null),
  } satisfies GeneratedImageFile;
});
