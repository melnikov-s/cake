import { Schema } from "effect";
import { storeSnapshotSchema } from "./StoreSnapshot";
import type { StoreSnapshot } from "r-state-tree";

/** A failed read is not an empty tab. Keep its original document intact. */
export function browserWindowState(read: () => string | null, write: (content: string) => void) {
  let snapshot: StoreSnapshot | undefined;
  let blocked: Error | undefined;
  try {
    const saved = read();
    if (saved !== null)
      snapshot = Schema.decodeUnknownSync(Schema.fromJsonString(storeSnapshotSchema))(saved);
  } catch (error) {
    blocked = new Error(
      "Tab state could not be restored. Saving is disabled to preserve the original document.",
      { cause: error },
    );
  }
  return {
    snapshot,
    blocked,
    save(capture: () => StoreSnapshot | undefined) {
      if (blocked) throw blocked;
      write(JSON.stringify(capture() ?? {}));
    },
  };
}
