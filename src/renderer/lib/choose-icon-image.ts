import {
  PROJECT_ICON_DATA_MAX_LENGTH,
  type ProjectIcon,
} from "../../contracts/application/application-data";
import type { Client } from "../client/Client";

/** Asks for an image file for a project or integration icon. Undefined if the user cancels. */
export async function chooseIconImage(
  filesystem: Client["filesystem"],
  signal: AbortSignal,
): Promise<ProjectIcon | undefined> {
  const selected = await filesystem.chooseAttachments({ signal });
  if (selected.length === 0) return undefined;
  const image = selected.find(
    (item): item is Extract<(typeof selected)[number], { kind: "image" }> => item.kind === "image",
  );
  if (
    !image ||
    (image.mimeType !== "image/png" &&
      image.mimeType !== "image/jpeg" &&
      image.mimeType !== "image/gif" &&
      image.mimeType !== "image/webp")
  )
    throw new Error("Choose a PNG, JPEG, GIF, or WebP image");
  if (image.data.length > PROJECT_ICON_DATA_MAX_LENGTH)
    throw new Error("Icons must be smaller than 750 KB");
  return { mimeType: image.mimeType, data: image.data };
}
