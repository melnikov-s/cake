import { Duration, Effect, Schema } from "effect";
import { ImageGenerationError } from "../../contracts/models/image-generation";
import type { NonChatModel } from "../../contracts/models/non-chat-model-catalog";
import {
  IntegrationRegistry,
  type ImageSource,
} from "../../services/integrations/IntegrationRegistry";
import { PiModels } from "../../services/pi/PiModels";

const listed = Schema.Array(
  Schema.Struct({
    provider: Schema.NonEmptyString,
    id: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    terms: Schema.optionalKey(Schema.String),
    unavailable: Schema.optionalKey(Schema.String),
  }),
);

const failed = (message: string) => new ImageGenerationError({ message });

/** The image models of one integration, or why it can't say. */
export const readImageSource = Effect.fn("Images.readSource")(({ images }: ImageSource) =>
  Effect.tryPromise({
    try: async (signal) => Schema.decodeUnknownPromise(listed)(await images.list({ signal })),
    catch: (cause) => failed(cause instanceof Error ? cause.message : String(cause)),
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(30),
      orElse: () => Effect.fail(failed("It did not list its image models in time.")),
    }),
  ),
);

/** Every image model in Cake, whichever integration has it. One broken integration hides no others. */
export const listImageModels = Effect.fn("Images.listModels")(function* (
  include: (source: ImageSource) => boolean = () => true,
) {
  const sources = (yield* (yield* IntegrationRegistry).imageSources()).filter(include);
  const lists = yield* Effect.forEach(
    sources,
    (source) =>
      readImageSource(source).pipe(
        Effect.map((models) =>
          models.map((model) => ({
            ...model,
            integration: source.id,
            integrationName: source.name,
          })),
        ),
        Effect.catch((error) =>
          Effect.as(Effect.logWarning(`${source.name} listed no image models`, error), []),
        ),
      ),
    { concurrency: "unbounded" },
  );
  return lists.flat();
});

/** Pi's image models and classifiers with their sign-ins, and the image models of other integrations. */
export const listNonChatModels = Effect.fn("Images.listNonChatModels")(function* (
  integration?: string,
) {
  const includes = (id: string) => integration === undefined || integration === id;
  const pi = includes("pi") ? yield* (yield* PiModels).listNonChat() : [];
  const others = yield* listImageModels(({ id }) => id !== "pi" && includes(id));
  const rows: NonChatModel[] = [
    ...pi,
    ...others.map(({ provider, unavailable, ...model }): NonChatModel => ({
      ...model,
      type: "image",
      provider,
      providerName: provider,
      input: ["text"],
      authenticated: unavailable === undefined,
      available: unavailable === undefined,
      authTypes: [],
      ...(unavailable ? { unavailable } : null),
    })),
  ];
  return rows;
});
