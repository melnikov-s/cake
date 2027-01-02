import { Effect, Fiber } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CHECKED_SILENT_MS,
  makeNetworkSocket,
  SILENT_MS,
} from "../../../src/renderer/client/networkSocket";

class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
  binaryType = "blob";
  readonly sent: string[] = [];
  closedWith: number | undefined;
  open() {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code = 1000) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.closedWith = code;
    this.dispatchEvent(new CloseEvent("close", { code }));
  }
  receive(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Keeps reading like the RPC client: whenever a socket ends, it asks for the next one. */
async function page() {
  const sockets: FakeSocket[] = [];
  const messages: unknown[] = [];
  const network = makeNetworkSocket("wss://cake.example/rpc", () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  const fiber = Effect.runFork(
    Effect.gen(function* () {
      const socket = yield* network.socket;
      const connection = Effect.gen(function* () {
        const reader = yield* socket.reader;
        while (true) messages.push(...(yield* reader.pull));
      }).pipe(Effect.scoped, Effect.exit);
      return yield* Effect.forever(connection);
    }).pipe(Effect.scoped),
  );
  await later(0);
  return {
    network,
    sockets,
    messages,
    current: () => sockets.at(-1)!,
    stop: () => Effect.runPromise(Fiber.interrupt(fiber)),
  };
}

it("keeps a slow connection while pieces of one large message still arrive", async () => {
  const { current, sockets, messages, stop } = await page();
  current().open();
  for (let second = 0; second < 60; second += 10) {
    await later(10_000);
    current().receive(`+${second} `);
  }
  current().receive(".");
  await later(0);
  expect(sockets).toHaveLength(1);
  expect(messages).toEqual(["0 10 20 30 40 50 "]);
  await stop();
});

it("keeps a slow connection while an upload still drains", async () => {
  const { current, sockets, stop } = await page();
  current().open();
  current().bufferedAmount = 600_000;
  for (let second = 0; second < 60; second += 1) {
    current().bufferedAmount -= 10_000;
    await later(1_000);
  }
  expect(sockets).toHaveLength(1);
  await stop();
});

it("replaces a connection on which nothing arrives", async () => {
  const { sockets, stop } = await page();
  sockets[0]!.open();
  await later(SILENT_MS + 2_000);
  expect(sockets[0]!.closedWith).toBe(4000);
  expect(sockets[0]!.sent).toContain('{"_tag":"Ping"}');
  expect(sockets).toHaveLength(2);
  await stop();
});

it("finds out quickly after waking up whether the connection survived", async () => {
  const { network, sockets, stop } = await page();
  sockets[0]!.open();
  network.wake();
  await later(1_000);
  sockets[0]!.receive('{"_tag":"Pong"}');
  await later(7_000);
  expect(sockets).toHaveLength(1);
  network.wake();
  await later(CHECKED_SILENT_MS + 2_000);
  expect(sockets).toHaveLength(2);
  await stop();
});

it("finds out quickly when messages have to leave, however many there are", async () => {
  const { network, sockets, stop } = await page();
  sockets[0]!.open();
  for (let second = 0; second < 6; second += 1) {
    network.confirm();
    await later(1_000);
  }
  expect(sockets[0]!.closedWith).toBe(4000);
  expect(sockets).toHaveLength(2);
  await stop();
});

it("replaces a connection that still receives but no longer sends", async () => {
  const { network, sockets, current, stop } = await page();
  sockets[0]!.open();
  network.confirm();
  for (let second = 0; second < 22; second += 1) {
    current().receive('{"_tag":"Chunk"}');
    await later(1_000);
  }
  expect(sockets[0]!.closedWith).toBe(4000);
  await stop();
});

it("keeps a checked connection while a large message is in front of the answer", async () => {
  const { network, sockets, current, stop } = await page();
  current().open();
  network.confirm();
  for (let second = 0; second < 40; second += 2) {
    current().receive("+piece");
    await later(2_000);
  }
  expect(sockets).toHaveLength(1);
  await stop();
});

it("waits longer for an answer where answers are slow", async () => {
  const { network, sockets, current, stop } = await page();
  current().open();
  network.confirm();
  await later(3_000);
  current().receive('{"_tag":"Pong"}');
  network.confirm();
  await later(8_000);
  expect(sockets).toHaveLength(1);
  await later(3_000);
  expect(sockets).toHaveLength(2);
  await stop();
});

it("waits longer after each failed attempt, and not at all once the page is back", async () => {
  const { network, sockets, current, stop } = await page();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    current().close(1006);
    await later(5_000);
  }
  const attempts = sockets.length;
  current().close(1006);
  await later(1_000);
  expect(sockets).toHaveLength(attempts);
  network.wake();
  await later(0);
  expect(sockets).toHaveLength(attempts + 1);
  await stop();
});

it("names the pieces it kept when it reconnects", async () => {
  const { sockets, messages, stop } = await page();
  sockets[0]!.open();
  sockets[0]!.receive("#aaaaaaaaaaaaHello ");
  sockets[0]!.receive("#bbbbbbbbbbbbthere");
  sockets[0]!.receive(".");
  await later(0);
  sockets[0]!.close(1006);
  await later(1_000);
  sockets[1]!.open();
  await later(0);
  expect(sockets[1]!.sent[0]).toBe("=aaaaaaaaaaaabbbbbbbbbbbb");
  sockets[1]!.receive("=bbbbbbbbbbbbaaaaaaaaaaaa");
  sockets[1]!.receive(".");
  await later(0);
  expect(messages).toEqual(["Hello there", "thereHello "]);
  await stop();
});
