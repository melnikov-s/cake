import { Schema } from "effect";
import { createStore, mount } from "r-state-tree";
import { expect, it, vi } from "vitest";
import {
  TurnId,
  type MessageDelivery,
} from "../../../../src/contracts/conversations/conversation-data";
import {
  MessageDropped,
  MessageOutboxStore,
  MessageTakenBack,
  type MessageAnswer,
  type OutgoingMessage,
} from "../../../../src/renderer/stores/MessageOutboxStore";
import { MessageReport } from "../../../../src/contracts/diagnostics/message-report";
import { browserStorage } from "../../../helpers/browserStorage";
import { hostConnection } from "../../../helpers/hostConnection";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

const image = { kind: "image", name: "a.png", mimeType: "image/png", data: "AAAA" } as const;

/** A chat that stays open. */
const open = new AbortController();

class Lost extends Error {}

/** A server that recognises an ID it already has, and a phone whose answers can get lost. */
function setup(
  options: {
    connected?: boolean;
    tab?: ReturnType<typeof browserStorage>;
    received?: string[];
  } = {},
) {
  const connection = hostConnection(options.connected ?? true);
  const tab = options.tab ?? browserStorage();
  const received = options.received ?? [];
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
  const reports: MessageReport[] = [];
  const outbox = mount(
    createStore(MessageOutboxStore, {
      connection,
      storage: tab.storage,
      send,
      check,
      withdraw,
      connectionLost: (error) => error instanceof Lost,
      report: (report) => reports.push(report),
    }),
  );
  return { connection, tab, received, attempts, network, send, check, withdraw, outbox, reports };
}

const message = (id: string, text = "Hello", sessionId = "chat"): OutgoingMessage => ({
  operation: "sessionChats.prompt",
  sessionId,
  input: { clientId: id, text },
});

it("releases page ownership and never settles another page's stored message after disposal", async () => {
  const { outbox, tab, send } = setup();
  const pending = Promise.withResolvers<MessageAnswer>();
  send.mockImplementationOnce(() => pending.promise);
  void outbox.deliver(message(A));
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  outbox[Symbol.dispose]();
  tab.takenElsewhere(A);
  pending.resolve(TurnId.make(A));
  await pending.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(tab.saved().map((m) => m.id)).toEqual([A]);
  expect(outbox.state(A)).toBeDefined();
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
  // Whoever sent it can try again under the same ID, so that Cake still recognises a copy.
  await expect(outbox.deliver(message(A))).resolves.toBe(A);
  await expect(outbox.deliver(message(A))).rejects.toBeInstanceOf(MessageDropped);
  expect(attempts).toEqual([A, B, A]);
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
  const tab = browserStorage();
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
  await vi.waitFor(() => expect(after.outbox.sentUnattended).toHaveLength(2));
  expect(after.received).toEqual([A, B]);
  expect(tab.saved()).toEqual([]);
});

it("keeps a refusal from after a reload until its chat is opened", async () => {
  const tab = browserStorage();
  const before = setup({ tab, connected: false });
  void before.outbox.deliver(message(A, "refused")).catch(() => undefined);
  before.outbox[Symbol.dispose]();
  const { outbox, attempts } = setup({ tab });
  await vi.waitFor(() => expect(tab.saved()[0]?.refusal).toBe("Model unavailable"));
  expect(attempts).toEqual([A]);
  await expect(outbox.adopt(A, open.signal)).rejects.toThrow("Model unavailable");
  expect(tab.saved()).toEqual([]);
});

it("does not upload an attachment again when Cake already has the message", async () => {
  const { connection, network, outbox, attempts, check } = setup();
  network.loseAnswer = true;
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

it("asks for a new side chat's own answer, which names the chat, without its files", async () => {
  const { connection, network, outbox, attempts, send } = setup();
  network.loseAnswer = true;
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
  expect(send.mock.lastCall?.[1].input).toEqual({ clientId: A, text: "Hello" });
});

it.each([
  ["does not ask for a missing file again when Cake has the message", true],
  ["asks for a missing file when Cake does not have the message", false],
] as const)("%s", async (_name, arrived) => {
  const tab = browserStorage();
  const before = setup({ tab });
  before.network[arrived ? "loseAnswer" : "loseRequest"] = true;
  const withFile = message(A);
  void before.outbox
    .deliver({ ...withFile, input: { ...withFile.input, attachments: [image] } })
    .catch(() => undefined);
  await vi.waitFor(() => expect(before.connection.connected).toBe(false));
  before.outbox[Symbol.dispose]();
  tab.files.clear();

  const { outbox, received, attempts } = setup({ tab, received: before.received });
  if (arrived) await vi.waitFor(() => expect(outbox.sentUnattended).toHaveLength(1));
  else await vi.waitFor(() => expect(outbox.returned[0]?.refusal).toMatch(/Add it again/));
  expect(attempts).toEqual([]);
  expect(received).toEqual(arrived ? [A] : []);
});

it("continues with a message that could not be taken back", async () => {
  const { connection, network, outbox, received, withdraw } = setup();
  network.loseRequest = true;
  const sent = outbox.deliver(message(A));
  await vi.waitFor(() => expect(connection.connected).toBe(false));
  withdraw.mockRejectedValueOnce(new Error("Unavailable"));
  const back = outbox.takeBack(A);
  network.loseRequest = false;
  connection.connectionChanged(true);
  await expect(back).rejects.toThrow("Unavailable");
  await expect(sent).resolves.toBe(A);
  expect(received).toEqual([A]);
});

it("keeps a message while its chat prepares it, and then sends it once", async () => {
  const { outbox, attempts, send, tab } = setup();
  outbox.hold(A, message(A, "raw"), "send");
  expect(tab.saved()).toMatchObject([{ id: A, held: "send", input: { text: "raw" } }]);
  await expect(outbox.deliver(message(A, "clean"))).resolves.toBe(A);
  expect(attempts).toEqual([A]);
  expect(send.mock.lastCall?.[1].input.text).toBe("clean");
  outbox.hold(B, message(B), "send");
  outbox.release(B);
  expect(tab.saved()).toEqual([]);
});

it.each(["page", "chat"])("does not lose a message when the %s closes first", async (closed) => {
  const tab = browserStorage();
  let { outbox, received } = setup({ tab });
  outbox.hold(A, message(A, "raw"), "send");
  outbox.hold(B, message(B, "first of a new session", "new"), "return");
  if (closed === "page") {
    outbox[Symbol.dispose]();
    outbox.abandon(A);
    outbox.release(B);
    ({ outbox, received } = setup({ tab }));
  } else {
    outbox.abandon(A);
    outbox.abandon(B);
  }
  await vi.waitFor(() => expect(received).toEqual([A]));
  expect(outbox.returned).toMatchObject([{ id: B, text: "first of a new session" }]);
  await expect(outbox.adopt(B, open.signal)).rejects.toThrow("The page was closed");
  await vi.waitFor(() => expect(tab.saved()).toEqual([]));
});

it("shows a message again when its chat was closed before Cake refused it", async () => {
  const { connection, outbox } = setup({ connected: false });
  const chat = new AbortController();
  const sent = outbox.deliver(message(A, "refused"), chat.signal);
  chat.abort();
  await expect(sent).rejects.toBeDefined();
  connection.connectionChanged(true);
  await vi.waitFor(() => expect(outbox.returned).toHaveLength(1));
  outbox.discard(A);
  expect(outbox.returned).toEqual([]);

  // The same for a chat that had taken over a message from an earlier page.
  connection.connectionChanged(false);
  void outbox.deliver(message(B, "refused"), AbortSignal.timeout(0)).catch(() => undefined);
  await vi.waitFor(() => expect(outbox.restoredFor("chat")).toHaveLength(1));
  const reopened = new AbortController();
  const adopted = outbox.adopt(B, reopened.signal);
  reopened.abort();
  await expect(adopted).rejects.toBeDefined();
  connection.connectionChanged(true);
  await vi.waitFor(() => expect(outbox.returned).toHaveLength(1));
});

it("forgets a message that another page sends, without returning it", async () => {
  const { connection, outbox, attempts, tab } = setup({ connected: false });
  const sent = outbox.deliver(message(A));
  tab.takenElsewhere(A);
  await expect(sent).rejects.toBeInstanceOf(MessageDropped);
  connection.connectionChanged(true);
  await outbox.deliver(message(B));
  expect(attempts).toEqual([B]);
});

it("forgets every waiting message on sign-out", async () => {
  const { connection, outbox, attempts, tab } = setup({ connected: false });
  const sent = outbox.deliver(message(A));
  expect(outbox.waiting).toBe(1);
  await outbox.clear();
  await expect(sent).rejects.toBeInstanceOf(MessageDropped);
  expect(tab.saved()).toEqual([]);
  connection.connectionChanged(true);
  await outbox.deliver(message(B));
  expect(attempts).toEqual([B]);
});

it("does not send a message that was forgotten while its chat still prepared it", async () => {
  const { outbox, attempts, tab } = setup();
  outbox.hold(A, message(A), "send");
  tab.takenElsewhere(A);
  await expect(outbox.deliver(message(A))).rejects.toBeInstanceOf(MessageDropped);
  outbox.hold(B, message(B), "send");
  await outbox.clear();
  await expect(outbox.deliver(message(B))).rejects.toBeInstanceOf(MessageDropped);
  // Its preparation can also fail after that.
  outbox.refuse(B, message(B), "No space left");
  expect(attempts).toEqual([]);
  expect(outbox.waiting).toBe(0);
  expect(tab.saved()).toEqual([]);
});

it("keeps the text of an interrupted take-back when no chat is open, and never sends it", async () => {
  const { connection, network, outbox, tab } = setup();
  network.loseRequest = true;
  outbox.deliver(message(A)).catch(() => undefined);
  await vi.waitFor(() => expect(connection.connected).toBe(false));
  outbox.takeBack(A).catch(() => undefined);
  outbox[Symbol.dispose]();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const next = setup({ tab });
    await vi.waitFor(() =>
      expect(next.outbox.returned).toMatchObject([
        { text: "Hello", refusal: "The message was taken back." },
      ]),
    );
    // Longer than the pause before a repeated attempt.
    await vi.advanceTimersByTimeAsync(400);
    expect(next.attempts).toEqual([]);
    await expect(next.outbox.adopt(A, open.signal)).rejects.toBeInstanceOf(MessageTakenBack);
    expect(next.outbox.returned).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("sends the next message once the chat shows the earlier one, whose answer is late", async () => {
  const { outbox, send, attempts, reports } = setup();
  const late = Promise.withResolvers<MessageAnswer>();
  send.mockImplementationOnce(() => late.promise);
  const first = outbox.deliver(message(A));
  const second = outbox.deliver(message(B));
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  outbox.confirm(B);
  expect(outbox.state(B)).toBe("sending");
  outbox.confirm(A);
  await expect(first).resolves.toBe(A);
  await expect(second).resolves.toBe(B);
  expect(attempts).toEqual([B]);
  late.reject(new Error("Too late to matter"));
  await late.promise.catch(() => undefined);
  expect(
    reports.map(({ messageId, outcome, learnedFrom }) => [messageId, outcome, learnedFrom]),
  ).toEqual([
    [A, "delivered", "chat"],
    [B, "delivered", undefined],
  ]);
});

it("sends the next message as soon as the earlier one was taken back", async () => {
  const { outbox, send } = setup();
  send.mockImplementationOnce(() => new Promise(() => undefined));
  const first = outbox.deliver(message(A));
  const second = outbox.deliver(message(B));
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  await expect(outbox.takeBack(A)).resolves.toBe("withdrawn");
  await expect(first).rejects.toBeInstanceOf(MessageTakenBack);
  await expect(second).resolves.toBe(B);
});

it("ends a message that Cake already had when it was taken back, without sending it again", async () => {
  const { outbox, send, withdraw } = setup();
  send.mockImplementationOnce(() => new Promise(() => undefined));
  withdraw.mockResolvedValueOnce("delivered");
  const sent = outbox.deliver(message(A));
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  await expect(outbox.takeBack(A)).resolves.toBe("delivered");
  await expect(sent).resolves.toBe(A);
  expect(outbox.state(A)).toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
});

it.each(["withdrawn", "delivered"] as const)(
  "lets only the answer to a cancel decide whether a message is %s",
  async (result) => {
    const { outbox, send, withdraw } = setup();
    const accepted = Promise.withResolvers<MessageAnswer>();
    const decided = Promise.withResolvers<MessageDelivery>();
    send.mockImplementationOnce(() => accepted.promise);
    withdraw.mockImplementationOnce(() => decided.promise);
    const sent = outbox.deliver(message(A));
    const settled = vi.fn();
    void sent.then(settled, settled);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    const back = outbox.takeBack(A);
    await vi.waitFor(() => expect(withdraw).toHaveBeenCalledOnce());
    // Cake has the message in its queue. Removing it there also ends its turn.
    accepted.resolve(TurnId.make(A));
    await accepted.promise;
    outbox.confirm(A);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).not.toHaveBeenCalled();
    expect(outbox.state(A)).toBe("taking-back");
    decided.resolve(result);
    await expect(back).resolves.toBe(result);
    if (result === "delivered") await expect(sent).resolves.toBe(A);
    else await expect(sent).rejects.toBeInstanceOf(MessageTakenBack);
  },
);

it("takes back a message that Cake had confirmed, also after a reload without a connection", async () => {
  const before = setup();
  await before.outbox.deliver(message(A));
  expect(before.tab.saved()).toEqual([]);
  before.connection.connectionChanged(false);
  void before.outbox.recall(A, message(A)).catch(() => undefined);
  expect(before.outbox.state(A)).toBe("taking-back");
  before.outbox[Symbol.dispose]();

  const { connection, outbox, withdraw, attempts, reports } = setup({
    tab: before.tab,
    connected: false,
  });
  expect(outbox.state(A)).toBe("taking-back");
  withdraw.mockResolvedValueOnce("withdrawn");
  connection.connectionChanged(true);
  await vi.waitFor(() => expect(outbox.returned).toMatchObject([{ id: A, text: "Hello" }]));
  expect(attempts).toEqual([]);
  expect(reports).toMatchObject([{ messageId: A, outcome: "cancelled" }]);
});

it("asks whether the connection works before each request", async () => {
  const { connection, outbox } = setup();
  const confirm = vi.spyOn(connection, "confirm");
  await outbox.deliver(message(A));
  expect(confirm).toHaveBeenCalledOnce();
});

it("reports what a message waited for and how a cancel ended, without its text", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  try {
    const { connection, outbox, reports, network } = setup({ connected: false });
    const sent = outbox.deliver(message(A, "a private text"));
    await vi.advanceTimersByTimeAsync(3_000);
    network.loseRequest = true;
    connection.connectionChanged(true);
    await vi.advanceTimersByTimeAsync(1_000);
    const back = outbox.takeBack(A);
    await vi.advanceTimersByTimeAsync(2_000);
    connection.connectionChanged(true);
    await expect(back).resolves.toBe("withdrawn");
    await expect(sent).rejects.toBeInstanceOf(MessageTakenBack);
    expect(reports).toEqual([
      {
        messageId: A,
        sessionId: "chat",
        operation: "sessionChats.prompt",
        outcome: "cancelled",
        totalMs: 6_000,
        waitedMs: { preparing: 0, earlierMessage: 0, noConnection: 6_000, answer: 0 },
        attempts: 1,
        lostConnections: 1,
        afterReload: false,
        turnRunning: false,
        cancel: { afterMs: 4_000, tookMs: 2_000 },
      },
    ]);
    expect(Schema.is(MessageReport)(reports[0])).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
