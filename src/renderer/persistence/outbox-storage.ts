import { Schema } from "effect";
import type { Attachment } from "../../contracts/conversations/session-contract";

export const MessageOperation = Schema.Literals([
  "sessionChats.prompt",
  "sessionChats.steer",
  "sessionChats.followUp",
  "sessionChats.editMessage",
  "projectSessions.start",
  "cakeChats.start",
  "cakeChats.startSideChat",
  "discussionSessions.start",
]);
export type MessageOperation = Schema.Schema.Type<typeof MessageOperation>;

const SavedMessage = Schema.Struct({
  id: Schema.String,
  operation: MessageOperation,
  sessionId: Schema.String,
  at: Schema.Number,
  /** It was handed to a connection, so Cake may have it. */
  left: Schema.Boolean,
  /** The person asked for it back. */
  recalled: Schema.Boolean,
  /** Cake refused it, and the person has not seen that yet. */
  refusal: Schema.optionalKey(Schema.String),
  /** The request without its files, which are too large for the tab's storage. */
  input: Schema.Record(Schema.String, Schema.Unknown),
  files: Schema.Boolean,
});
export interface SavedMessage extends Schema.Schema.Type<typeof SavedMessage> {}

/** The content of one attachment: an image's data, or a file chosen in this browser. */
type StoredFile = { readonly data: string } | { readonly path: string; readonly file: Blob };

export interface OutboxStorage {
  load(): SavedMessage[];
  save(messages: readonly SavedMessage[]): void;
  putFiles(id: string, attachments: readonly Attachment[]): Promise<void>;
  /** The attachments with their content, or undefined if any of it is gone. */
  restoreFiles(
    id: string,
    attachments: readonly Attachment[],
  ): Promise<readonly Attachment[] | undefined>;
  removeFiles(id: string): Promise<void>;
}

const KEY = "cake.browser.outbox.v1";
const DATABASE = "cake-outbox";
const FILES = "files";
/** A closed tab cannot clean up after itself. */
const FILES_EXPIRE_MS = 7 * 24 * 60 * 60 * 1000;

const isBrowserFile = (attachment: Attachment) =>
  attachment.kind === "file" && attachment.path.startsWith("browser-file:");
export const hasContent = (attachment: Attachment) =>
  attachment.kind === "image" || isBrowserFile(attachment);

/** An attachment's place in a saved message. Its content is stored separately. */
export const withoutContent = (attachment: Attachment): Attachment =>
  attachment.kind === "image" ? { ...attachment, data: "" } : attachment;

const request = <Value>(operation: IDBRequest<Value>) =>
  new Promise<Value>((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });

const open = () => {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(FILES);
  return request(opening);
};

/**
 * Keeps unsent messages of this tab across a reload. Their text is saved before the send returns:
 * iOS can discard a page at any moment without telling it. Files follow in IndexedDB.
 */
export function browserOutboxStorage(files: {
  get(path: string): Blob;
  restore(path: string, file: Blob, name: string): void;
}): OutboxStorage {
  const database = open().then(async (db) => {
    const store = db.transaction(FILES, "readwrite").objectStore(FILES);
    const expired = (await request(store.getAllKeys())).filter(
      (key) => Number(String(key).split(" ")[0]) < Date.now() - FILES_EXPIRE_MS,
    );
    for (const key of expired) store.delete(key);
    return db;
  });
  database.catch(() => undefined);
  const keyFor = async (store: IDBObjectStore, id: string) =>
    (await request(store.getAllKeys())).find((key) => String(key).endsWith(` ${id}`));
  return {
    load: () => {
      try {
        const saved = sessionStorage.getItem(KEY);
        return saved
          ? [...Schema.decodeUnknownSync(Schema.Array(SavedMessage))(JSON.parse(saved))]
          : [];
      } catch {
        return [];
      }
    },
    save: (messages) => {
      try {
        if (messages.length) sessionStorage.setItem(KEY, JSON.stringify(messages));
        else sessionStorage.removeItem(KEY);
      } catch {
        // The tab's storage is full. The message still goes out from this page.
      }
    },
    putFiles: async (id, attachments) => {
      const content = attachments.map((attachment): StoredFile | undefined =>
        attachment.kind === "image"
          ? { data: attachment.data }
          : isBrowserFile(attachment) && attachment.kind === "file"
            ? { path: attachment.path, file: files.get(attachment.path) }
            : undefined,
      );
      const db = await database;
      await request(
        db.transaction(FILES, "readwrite").objectStore(FILES).put(content, `${Date.now()} ${id}`),
      );
    },
    restoreFiles: async (id, attachments) => {
      const store = (await database).transaction(FILES).objectStore(FILES);
      const key = await keyFor(store, id);
      // SAFETY: only putFiles writes to this store, in this shape.
      const content =
        key === undefined
          ? undefined
          : ((await request(store.get(key))) as (StoredFile | undefined)[] | undefined);
      const restored: Attachment[] = [];
      for (const [index, attachment] of attachments.entries()) {
        const stored = content?.[index];
        if (!hasContent(attachment)) restored.push(attachment);
        else if (attachment.kind === "image" && stored && "data" in stored)
          restored.push({ ...attachment, data: stored.data });
        else if (attachment.kind === "file" && stored && "file" in stored) {
          files.restore(stored.path, stored.file, attachment.name);
          restored.push(attachment);
        } else return undefined;
      }
      return restored;
    },
    removeFiles: async (id) => {
      const store = (await database).transaction(FILES, "readwrite").objectStore(FILES);
      const key = await keyFor(store, id);
      if (key !== undefined) store.delete(key);
    },
  };
}
