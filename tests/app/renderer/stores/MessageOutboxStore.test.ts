import { createStore, mount } from "r-state-tree";
import { expect, it, vi } from "vitest";
import {
  TurnId,
  type MessageDelivery,
} from "../../../../src/contracts/conversations/conversation-data";
import type {
  OutboxStorage,
  SavedMessage,
} from "../../../../src/renderer/persistence/outbox-storage";
import {
  MessageOutboxStore,
  MessageTakenBack,
  type MessageAnswer,
  type OutgoingMessage,
} from "../../../../src/renderer/stores/MessageOutboxStore";
import { hostConnection } from "../../../helpers/hostConnection";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

class Lost extends Error {}

/** What the tab keeps when its page is loaded again. */
function tabStorage() {
  let saved = "[]";
  const files = new Map<string, OutgoingMessage["input"]["attachments"]>();
  const storage: OutboxStorage = {
    load: () => JSON.parse(saved),
    save: (messages) => (saved = JSON.stringify(messages)),
    putFiles: async (id, attachments) => void files.set(id, attachments),
    restoreFiles: async (id) => files.get(id),
    removeFiles: async (id) => void files.delete(id),
  };
  return { storage, saved: (): SavedMessage[] => JSON.parse(saved) };
}

/** A server that recognises an ID it already has, and a phone whose answers can get lost. */
function setup(options: { connected?: boolean; tab?: ReturnType<typeof tabStorage> } = {}) {
  const connection = hostConnection(options.connected ?? true);
  const tab = options.tab ?? tabStorage();
  const received: string[] = [];
  const attempts: string[] = [];
  const network = { loseAnswer: false, loseRequest: false };
  const lose = () => {
    connection.connectionChanged(false);
    throw new Lost();
  };
  const send = vi.fn(async (id: string, { input }: OutgoingMessage): Promise<MessageAnswer> => {
    attempts.push(id);
    if (network.loseRequest) lose();
    if (input.text === "refused") throw new Error("Model unavailable");
    if (!received.includes(id)) received.push(id);
    if (network.loseAnswer) lose();
    return TurnId.make(id);
  });
  const check = vi.fn(async (_sessionId: string, id: string): Promise<MessageDelivery> =>
    received.includes(id) ? "delivered" : "unknown",
  );
  const withdraw = vi.fn(async (_sessionId: string, id: string): Promise<MessageDelivery> =>
    received.includes(id) ? "delivered" : "withdrawn",
  );
  const outbox = mount(
    createStore(MessageOutboxStore, {
      connection,
      storage: tab.storage,
      send,
      check,
      withdraw,
      connectionLost: (error) => error instanceof Lost,
    }),
  );
  return { connection, tab, received, attempts, network, check, withdraw, outbox };
}

const message = (id: string, text = "Hello", sessionId = "chat"): OutgoingMessage => ({
  operation: "sessionChats.prompt",
  sessionId,
  input: { clientId: id, text },
});

it("sends a message again under its own ID when the answer was lost", async () => {
  const { connection, network, outbox, received, attempts, tab } = setup();
  network.loseAnswer = true;
  const sent = outbox.deliver(message(A));
  await vi.waitFor(() => expect(outbox.state(A)).toBe("waiting"));
  network.loseAnswer = false;
  connection.connectionChanged(true);
  await expect(sent).resolves.toBe(A);
  expect(attempts).toEqual([A, A]);
  expect(received).toEqual([A]);
  expect(outbox.state(A)).toBeUndefined();
  expect(tab.saved()).toEqual([]);
});

it("keeps the order within a chat, and lets other chats pass", async () => {
  const { connection, network, outbox, received } = setup();
  network.loseRequest = true;
  const sent = [outbox.deliver(message(A)), outbox.deliver(message(B))];
  await vi.waitFor(() => expect(connection.connected).toBe(false));
  sent.push(outbox.deliver(message(C, "Hello", "other")));
  network.loseRequest = false;
  connection.connectionChanged(true);
  await Promise.all(sent);
  expect(received.filter((id) => id !== C)).toEqual([A, B]);
  expect(received).toContain(C);
});

it("reports a refusal once and does not repeat the message", async () => {
  const { outbox, attempts } = setup();
  await expect(outbox.deliver(message(A, "refused"))).rejects.toThrow("Model unavailable");
  await expect(outbox.deliver(message(B))).resolves.toBe(B);
  expect(attempts).toEqual([A, B]);
});

it("takes back a message that never left without asking Cake", async () => {
  const { connection, outbox, attempts, withdraw } = setup({ connected: false });
  const sent = outbox.deliver(message(A));
  await expect(outbox.takeBack(A)).resolves.toBe("withdrawn");
  await expect(sent).rejects.toBeInstanceOf(MessageTakenBack);
  connection.connectionChanged(true);
  await outbox.deliver(message(B));
  expect(attempts).toEqual([B]);
  expect(withdraw).not.toHaveBeenCalled();
});

it.each([
  ["stays sent if Cake already has it", "loseAnswer", "delivered"],
  ["comes back if it never arrived", "loseRequest", "withdrawn"],
] as const)("a message that left %s", async (_name, loss, status) => {
  const { connection, network, outbox, received } = setup();
  network[loss] = true;
  const sent = outbox.deliver(message(A));
  sent.catch(() => undefined);
  await vi.waitFor(() => expect(connection.connected).toBe(false));
  const back = outbox.takeBack(A);
  expect(outbox.state(A)).toBe("taking-back");
  network[loss] = false;
  connection.connectionChanged(true);
  await expect(back).resolves.toBe(status);
  if (status === "delivered") await expect(sent).resolves.toBe(A);
  else await expect(sent).rejects.toBeInstanceOf(MessageTakenBack);
  expect(received).toEqual(status === "delivered" ? [A] : []);
});

it("sends what waited after the page was loaded again, and says that it did", async () => {
  const tab = tabStorage();
  const before = setup({ tab });
  before.network.loseAnswer = true;
  void before.outbox.deliver(message(A)).catch(() => undefined);
  await vi.waitFor(() => expect(before.connection.connected).toBe(false));
  void before.outbox.deliver(message(B)).catch(() => undefined);
  before.outbox[Symbol.dispose]();

  const after = setup({ tab, connected: false });
  after.received.push(A);
  expect(after.outbox.restoredFor("chat").map(({ id }) => id)).toEqual([A, B]);
  after.connection.connectionChanged(true);
  await vi.waitFor(() => expect(after.outbox.sentAfterReload).toHaveLength(2));
  expect(after.received).toEqual([A, B]);
  expect(tab.saved()).toEqual([]);
});

it("keeps a refusal from after a reload until its chat is opened", async () => {
  const tab = tabStorage();
  const before = setup({ tab, connected: false });
  void before.outbox.deliver(message(A, "refused")).catch(() => undefined);
  before.outbox[Symbol.dispose]();
  const { outbox, attempts } = setup({ tab });
  await vi.waitFor(() => expect(tab.saved()[0]?.refusal).toBe("Model unavailable"));
  expect(attempts).toEqual([A]);
  await expect(outbox.adopt(A)).rejects.toThrow("Model unavailable");
  expect(tab.saved()).toEqual([]);
});

it("does not upload an attachment again when Cake already has the message", async () => {
  const { connection, network, outbox, attempts, check } = setup();
  network.loseAnswer = true;
  const image = { kind: "image", name: "a.png", mimeType: "image/png", data: "AAAA" } as const;
  const withImage = message(A);
  const sent = outbox.deliver({
    ...withImage,
    input: { ...withImage.input, attachments: [image] },
  });
  await vi.waitFor(() => expect(connection.connected).toBe(false));
  network.loseAnswer = false;
  connection.connectionChanged(true);
  await expect(sent).resolves.toBe(A);
  expect(attempts).toEqual([A]);
  expect(check).toHaveBeenCalledExactlyOnceWith("chat", A);
});

it("asks for a new side chat's own answer, which names the chat", async () => {
  const { connection, network, outbox, attempts, check } = setup();
  network.loseAnswer = true;
  const image = { kind: "image", name: "a.png", mimeType: "image/png", data: "AAAA" } as const;
  const sent = outbox.deliver({
    operation: "discussionSessions.start",
    sessionId: "chat",
    input: { clientId: A, text: "Hello", attachments: [image] },
  });
  await vi.waitFor(() => expect(connection.connected).toBe(false));
  network.loseAnswer = false;
  connection.connectionChanged(true);
  await expect(sent).resolves.toBe(A);
  expect(attempts).toEqual([A, A]);
  expect(check).not.toHaveBeenCalled();
});
