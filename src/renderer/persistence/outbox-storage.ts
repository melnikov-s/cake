import { Option, Schema } from "effect";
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
  /** Its chat was still preparing it. */
  held: Schema.optionalKey(Schema.Literals(["send", "return"])),
  /** The request without its files, which are too large for this storage. */
  input: Schema.Record(Schema.String, Schema.Unknown),
  files: Schema.Boolean,
});
export interface SavedMessage extends Schema.Schema.Type<typeof SavedMessage> {}

const StoredMessage = Schema.fromJsonString(
  Schema.Struct({
    ...SavedMessage.fields,
    /** The page that sends it. */
    owner: Schema.String,
    /** Who wrote it. Nobody else may send it. */
    account: Schema.String,
  }),
);
type StoredMessage = Schema.Schema.Type<typeof StoredMessage>;

/** The content of one attachment: an image's data, or a file chosen in this browser. */
type StoredFile = { readonly data: string } | { readonly path: string; readonly file: Blob };

export interface OutboxStorage {
  /**
   * `take` receives the messages of pages that are gone, now and whenever another page goes away.
   * `drop` names a message that another page took or that a sign-out removed.
   */
  connect(page: {
    signal: AbortSignal;
    take(messages: readonly SavedMessage[]): void;
    drop(id: string): void;
  }): void;
  put(message: SavedMessage): void;
  remove(id: string): void;
  /** Removes every message of this account, also those of other open pages. */
  clear(): Promise<void>;
  /** How many messages of this account Cake does not have yet, in all open pages. */
  waiting(): number;
  putFiles(id: string, attachments: readonly Attachment[]): Promise<void>;
  /** The attachments with their content, or undefined if any of it is gone. */
  restoreFiles(
    id: string,
    attachments: readonly Attachment[],
  ): Promise<readonly Attachment[] | undefined>;
  removeFiles(id: string): Promise<void>;
}

const KEY = "cake.browser.message.";
const DATABASE = "cake-outbox";
const FILES = "files";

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

/** Held by an open page for as long as it sends its messages. */
const lockOf = (owner: string) => `cake.outbox.${owner}`;

const stored = () => {
  try {
    return Object.keys(localStorage).flatMap((key) => {
      if (!key.startsWith(KEY)) return [];
      const message = Schema.decodeUnknownOption(StoredMessage)(localStorage.getItem(key));
      return Option.toArray(message);
    });
  } catch {
    // The browser blocks site data. Messages still go out from this page.
    return [];
  }
};
const forget = (id: string) => {
  try {
    localStorage.removeItem(KEY + id);
  } catch {
    // Nothing could be stored either.
  }
};

/**
 * Keeps unsent messages of this browser while its pages come and go. iOS can discard a page at any
 * moment, and empties sessionStorage when it closes an app opened from the Home Screen, so the text
 * is in localStorage before the send returns. Files follow in IndexedDB.
 *
 * Each message belongs to one page. A page holds a lock while it is open; the page the person looks
 * at waits for the locks of the others and takes over what they leave behind.
 */
export function browserOutboxStorage(
  files: {
    get(path: string): Blob;
    restore(path: string, file: Blob, name: string): void;
  },
  account: string,
): OutboxStorage {
  const owner = crypto.randomUUID();
  const mine = () => stored().filter((message) => message.account === account);
  const write = (message: StoredMessage) => {
    try {
      localStorage.setItem(KEY + message.id, Schema.encodeSync(StoredMessage)(message));
    } catch {
      // The storage is full or blocked. The message still goes out from this page.
    }
  };
  const database = open().then(async (db) => {
    const store = db.transaction(FILES, "readwrite").objectStore(FILES);
    const keys = await request(store.getAllKeys());
    for (const key of keys) if (localStorage.getItem(KEY + String(key)) === null) store.delete(key);
    return db;
  });
  database.catch(() => undefined);
  const filesStore = async (mode: IDBTransactionMode) =>
    (await database).transaction(FILES, mode).objectStore(FILES);
  return {
    connect: ({ take, drop, signal }) => {
      const { locks } = navigator;
      let page = new AbortController();
      const openPage = () => {
        page = new AbortController();
        const active = page.signal;
        void locks
          .request(lockOf(owner), { signal: active }, () => {
            if (active.aborted) return;
            return new Promise<void>((done) =>
              active.addEventListener("abort", () => done(), { once: true }),
            );
          })
          .catch(() => undefined);
      };
      const awaited = new Set<string>();
      let hidden = new AbortController();
      const takeOver = () => {
        if (page.signal.aborted || signal.aborted || document.visibilityState !== "visible") return;
        const left = mine().sort((one, other) => one.at - other.at);
        for (const { owner: other } of left) {
          if (other === owner || awaited.has(other)) continue;
          awaited.add(other);
          const waiting = hidden.signal;
          void locks
            .request(lockOf(other), { signal: waiting }, () => {
              if (waiting.aborted) return;
              const messages = mine()
                .filter((message) => message.owner === other)
                .sort((one, next) => one.at - next.at);
              for (const message of messages) write({ ...message, owner });
              take(messages.map(({ owner: _owner, account: _account, ...message }) => message));
            })
            .catch(() => undefined)
            .finally(() => awaited.delete(other));
        }
      };
      openPage();
      takeOver();
      const closePage = () => {
        page.abort();
        hidden.abort();
      };
      signal.addEventListener(
        "abort",
        () => {
          closePage();
          void database.then(
            (db) => db.close(),
            () => undefined,
          );
        },
        { once: true },
      );
      window.addEventListener("pagehide", closePage, { signal });
      window.addEventListener(
        "pageshow",
        ({ persisted }) => {
          if (!persisted) return;
          hidden = new AbortController();
          openPage();
          // Another page may have continued with these messages while this one was away.
          for (const message of stored()) if (message.owner !== owner) drop(message.id);
          takeOver();
        },
        { signal },
      );
      window.addEventListener(
        "storage",
        ({ key, newValue }) => {
          if (key?.startsWith(KEY) && newValue === null) drop(key.slice(KEY.length));
          takeOver();
        },
        { signal },
      );
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.visibilityState === "visible") return takeOver();
          hidden.abort();
          hidden = new AbortController();
        },
        { signal },
      );
    },
    put: (message) => write({ ...message, owner, account }),
    remove: forget,
    clear: async () => {
      const ids = mine().map(({ id }) => id);
      for (const id of ids) forget(id);
      const store = await filesStore("readwrite");
      for (const id of ids) store.delete(id);
    },
    waiting: () => mine().length,
    putFiles: async (id, attachments) => {
      const content = attachments.map((attachment): StoredFile | undefined =>
        attachment.kind === "image"
          ? { data: attachment.data }
          : isBrowserFile(attachment) && attachment.kind === "file"
            ? { path: attachment.path, file: files.get(attachment.path) }
            : undefined,
      );
      await request((await filesStore("readwrite")).put(content, id));
    },
    restoreFiles: async (id, attachments) => {
      // SAFETY: only putFiles writes to this store, in this shape.
      const content = (await request((await filesStore("readonly")).get(id))) as
        | (StoredFile | undefined)[]
        | undefined;
      const restored: Attachment[] = [];
      for (const [index, attachment] of attachments.entries()) {
        const kept = content?.[index];
        if (!hasContent(attachment)) restored.push(attachment);
        else if (attachment.kind === "image" && kept && "data" in kept)
          restored.push({ ...attachment, data: kept.data });
        else if (attachment.kind === "file" && kept && "file" in kept) {
          files.restore(kept.path, kept.file, attachment.name);
          restored.push(attachment);
        } else return undefined;
      }
      return restored;
    },
    removeFiles: async (id) => void (await filesStore("readwrite")).delete(id),
  };
}
