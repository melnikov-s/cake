import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

/**
 * Counters that earlier versions of Cake compiled and saved, with Cake's own script inside. Each was
 * written by the code of its `commit`: `compileInlineWidget` and `WidgetBrowserOutputs.retain`. They
 * stand for what users have, so never make them again with newer code; add one instead.
 *
 * All show `#count` and save with `#add`. Those of November and later also have `#ask` for a command,
 * `#event` and `#session`. Those of January add `#surface`, a toolbar button and a view tool.
 */
export const savedWidgets = [
  "2026-10-12-react",
  "2026-10-31-html",
  "2026-11-11-react",
  "2027-01-01-html",
  "2027-01-01-react",
] as const;
export type SavedWidgetName = (typeof savedWidgets)[number];

interface SavedWidget {
  readonly commit: string;
  readonly language: "html" | "react";
  readonly source: string;
  readonly manifest: string;
  readonly document: string;
}

export const savedWidget = (name: SavedWidgetName): SavedWidget =>
  JSON.parse(
    gunzipSync(
      readFileSync(join(import.meta.dirname, "saved-widgets", `${name}.json.gz`)),
    ).toString("utf8"),
  );

/** Puts the files where that version of Cake left them. */
export async function restoreSavedWidget(root: string, name: SavedWidgetName) {
  const { manifest, document } = savedWidget(name);
  const digest = createHash("sha256").update(manifest).digest("hex");
  await mkdir(join(root, digest), { recursive: true });
  await writeFile(join(root, digest, "manifest.json"), manifest);
  await writeFile(join(root, digest, "document.html"), document);
  return { digest };
}
