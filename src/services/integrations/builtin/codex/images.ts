import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { Schema } from "effect";
import type { CodexServer } from "../../codex-server";
import type { Item } from "./protocol";

export function inlineImage(url: string | undefined | null) {
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/s.exec(url ?? "");
  return match?.[1] && match[2] ? { mimeType: match[1], data: match[2] } : undefined;
}

type Generation = Extract<Item, { type: "imageGeneration" }>;
export function generatedImage(item: Generation) {
  if (!item.result) return;
  const inline = inlineImage(item.result);
  if (inline) return inline;
  const data = item.result;
  const mimeType = data.startsWith("/9j/")
    ? "image/jpeg"
    : data.startsWith("UklGR")
      ? "image/webp"
      : data.startsWith("iVBOR")
        ? "image/png"
        : undefined;
  return mimeType ? { mimeType, data } : undefined;
}

/** Prefer the native attachment store. Never turn an arbitrary transcript path
 * into an instruction to read and display a local file. */
export async function hydrateImage(
  env: NodeJS.ProcessEnv,
  server: CodexServer,
  threadId: string,
  turnId: string,
  item: Item,
): Promise<Item> {
  if (item.type !== "imageGeneration" || item.status !== "completed" || item.failure || item.result)
    return item;
  if (item.fileId) {
    const image = await server
      .request("thread/images/read", Schema.Struct({ result: Schema.String }), {
        threadId,
        turnId,
        itemId: item.id,
        index: 0,
      })
      .catch(() => undefined);
    if (image?.result) return { ...item, result: image.result };
  }
  if (item.savedPath) {
    const root = join(env.CODEX_HOME ?? join(env.HOME ?? homedir(), ".codex"), "generated_images");
    try {
      const path = await realpath(item.savedPath);
      if (path.startsWith((await realpath(root)) + sep))
        return { ...item, result: await readFile(path, "base64") };
    } catch {
      // Keep the path visible even if the user moved the file.
    }
  }
  return item;
}
