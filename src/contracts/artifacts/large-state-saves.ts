import { Schema } from "effect";
import { MAX_ARTIFACT_STATE_BYTES } from "./artifact-state";

/** What every message of a browser may have. */
export const MAX_BROWSER_MESSAGE_BYTES = 1024 * 1024;

/**
 * A signed-in browser can save as much widget data as Cake keeps, plus 64 KiB for the rest of the
 * message, such as the paths of the edits. With more than that, data that is too large would fail
 * later and without this reason.
 */
export const MAX_BROWSER_SAVE_BYTES = MAX_ARTIFACT_STATE_BYTES + 64 * 1024;

/** Tag in Cake's page with the largest save, in bytes, that its listener accepts from this page. */
export const browserSaveLimitMeta = "cake-save-limit";

/** The Cake commands that do the same as a widget's own save. */
export const StateSaveCommand = Schema.Literals([
  "artifacts.state.replace",
  "artifacts.state.update",
]);

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);
export const saveTooLarge = (bytes: number, limit: number) =>
  `This save is too large for a browser: ${megabytes(bytes)} MB, and the limit is ${megabytes(limit)} MB. Nothing was saved. Smaller saves still work.`;
