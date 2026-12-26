import { DatabaseSync } from "node:sqlite";
import { makeDeliveredMessagesLayer } from "../../src/services/storage/DeliveredMessages";

/** The real record, forgotten when its Scope closes. */
export const inMemoryDeliveredMessages = makeDeliveredMessagesLayer(
  async () => new DatabaseSync(":memory:"),
);
