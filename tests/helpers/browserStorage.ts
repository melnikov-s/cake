import type { Attachment } from "../../src/contracts/conversations/session-contract";
import type { OutboxStorage, SavedMessage } from "../../src/renderer/persistence/outbox-storage";

/** What the browser keeps when its page is loaded again. */
export function browserStorage() {
  const messages = new Map<string, string>();
  const files = new Map<string, readonly Attachment[]>();
  let drop: (id: string) => void = () => undefined;
  const saved = () => [...messages.values()].map((item): SavedMessage => JSON.parse(item));
  const storage: OutboxStorage = {
    connect: (page) => {
      drop = page.drop;
      page.signal.addEventListener(
        "abort",
        () => {
          if (drop === page.drop) drop = () => undefined;
        },
        { once: true },
      );
      page.take(saved());
    },
    put: (item) => void messages.set(item.id, JSON.stringify(item)),
    remove: (id) => void messages.delete(id),
    clear: async () => messages.clear(),
    waiting: () => messages.size,
    putFiles: async (id, attachments) => void files.set(id, attachments),
    restoreFiles: async (id) => files.get(id),
    removeFiles: async (id) => void files.delete(id),
  };
  return { storage, saved, files, takenElsewhere: (id: string) => drop(id) };
}
