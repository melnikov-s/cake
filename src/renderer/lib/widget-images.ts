import { MAX_PASTED_TEXT_BYTES } from "../../contracts/conversations/task-input";

/** Cake keeps the original of every sent attachment, up to this size. */
const MAX_IMAGE_BYTES = MAX_PASTED_TEXT_BYTES;
const MAX_IMAGES_BYTES = 48_000_000;

const signatures = [
  { mimeType: "image/png", extension: "png", at: 0, bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mimeType: "image/jpeg", extension: "jpg", at: 0, bytes: [0xff, 0xd8, 0xff] },
  { mimeType: "image/gif", extension: "gif", at: 0, bytes: [0x47, 0x49, 0x46, 0x38] },
  { mimeType: "image/webp", extension: "webp", at: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
] as const;

/** Reads the type from the content, never from what the widget says it is. */
export async function readWidgetImages(images: readonly Blob[]) {
  if (images.some(({ size }) => size > MAX_IMAGE_BYTES))
    throw new Error("An image is larger than 8 MB.");
  if (images.reduce((total, { size }) => total + size, 0) > MAX_IMAGES_BYTES)
    throw new Error("The images are larger than 48 MB together.");
  return Promise.all(
    images.map(async (image, index) => {
      const data = await base64(image);
      const head = Uint8Array.from(atob(data.slice(0, 16)), (character) => character.charCodeAt(0));
      const type = signatures.find(({ at, bytes }) =>
        bytes.every((byte, offset) => head[at + offset] === byte),
      );
      if (!type) throw new Error("Images must be PNG, JPEG, GIF or WebP.");
      const name = image instanceof File ? image.name.replace(/\.[^.]*$/, "") : "";
      return {
        kind: "image" as const,
        name: `${name.replace(/[^\w.-]+/g, "-").slice(0, 100) || `image-${index + 1}`}.${type.extension}`,
        mimeType: type.mimeType,
        data,
      };
    }),
  );
}

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("An image could not be read."));
    // A data URL of an empty file has no comma-separated content.
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(blob);
  });
}
