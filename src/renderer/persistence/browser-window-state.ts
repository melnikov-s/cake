import { Schema } from "effect";
import { storeSnapshotSchema } from "./StoreSnapshot";
import type { StoreSnapshot } from "r-state-tree";

/** Phone text outlives a tab. Scope shared records to the account that opened it. */
export function phoneDraftStorage(account: string) {
  const draftKey = (sessionId: string) =>
    "cake.phone.draft.v1:" + JSON.stringify([account, sessionId]);
  return {
    read: (id: string) => localStorage.getItem(draftKey(id)),
    write(id: string, text: string) {
      const key = draftKey(id);
      if (text) localStorage.setItem(key, text);
      else localStorage.removeItem(key);
    },
  };
}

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
