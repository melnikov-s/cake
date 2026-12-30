import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import { ImageGenerationError } from "../../contracts/models/image-generation";
import type { IntegrationImage } from "../../integration-sdk";

const extensions = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/webp", ".webp"],
  ["image/gif", ".gif"],
]);

const failed = (cause: unknown) =>
  new ImageGenerationError({
    message: `Cake could not save the image: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

/**
 * Images that agents made with images.generate. They belong to no checkout, so messages can link to
 * them for good. Cake never deletes them.
 */
export class GeneratedImages extends Context.Service<
  GeneratedImages,
  {
    /** Creates the folder. Called before an image is made, so that no paid image is lost to it. */
    readonly prepare: () => Effect.Effect<void, ImageGenerationError>;
    /** The absolute path of the saved image. */
    readonly save: (image: IntegrationImage) => Effect.Effect<string, ImageGenerationError>;
  }
>()("cake/services/filesystem/GeneratedImages") {}

export const makeGeneratedImagesLive = (directory: string) =>
  Layer.succeed(
    GeneratedImages,
    GeneratedImages.of({
      prepare: Effect.fn("GeneratedImages.prepare")(() =>
        Effect.tryPromise({
          try: async () => {
            await mkdir(directory, { recursive: true, mode: 0o700 });
          },
          catch: failed,
        }),
      ),
      save: Effect.fn("GeneratedImages.save")((image) =>
        Effect.tryPromise({
          try: async () => {
            const extension = extensions.get(image.mimeType);
            if (!extension) throw new Error(`${image.mimeType} is not a supported image type`);
            const path = join(directory, `image-${randomUUID()}${extension}`);
            const temporary = `${path}.tmp`;
            try {
              await writeFile(temporary, Buffer.from(image.data, "base64"), { mode: 0o600 });
              await rename(temporary, path);
            } catch (cause) {
              await rm(temporary, { force: true });
              throw cause;
            }
            return path;
          },
          catch: failed,
        }).pipe(Effect.uninterruptible),
      ),
    }),
  );
