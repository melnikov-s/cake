import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Queue } from "effect";
import { expect } from "vitest";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { openNetworkListener } from "../../src/server/NetworkListener";
import { MAX_WAITING } from "../../src/server/waitingConnections";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { rawClient } from "./fixtures/network-client";
import { testRemoteAccess } from "./fixtures/sign-ins";

const origin = "https://laptop.tailnet.ts.net";
const host = "laptop.tailnet.ts.net";
const session = "signed-in-browser";
const cookie = `__Host-cake-session=${session}`;
/** More than socket buffers hold, so the sender depends on the reader. */
const largeAsset = randomBytes(24 * 1024 * 1024);

/**
 * macOS queues 128 connections that a server has not accepted yet and resets the rest, before
 * Cake sees them. So no more than this many arrive at once. All of them stay open.
 */
const ARRIVING = 50;

const setup = Effect.fn("WaitingConnectionsTest.setup")(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-waiting-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(async () => {
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<!doctype html><title>Cake</title>");
    await writeFile(join(directory, "assets", "large.png"), largeAsset);
  });
  const { auth } = yield* testRemoteAccess({
    origin,
    google: {
      clientId: "test.apps.googleusercontent.com",
      allowedEmails: ["owner@gmail.com"],
      bindAccount: async () => {},
    },
    sessions: [
      {
        key: createHash("sha256").update(session).digest("base64url"),
        email: "owner@gmail.com",
        expires: Date.now() + 60 * 60 * 1000,
      },
    ],
  });
  const backend = yield* makeNetworkTestBackend();
  const listener = yield* openNetworkListener(
    {
      port: 0,
      browserAssetsDirectory: directory,
      allowedHosts: [host],
      allowedOrigins: [origin],
    },
    {
      homeDirectory: directory,
      cakeChat: {
        agentDirectory: directory,
        location: cakeChatLocations.make({ homeDirectory: directory, sessionDirectory: directory }),
      },
    },
    undefined,
    auth,
  ).pipe(Effect.provideContext(backend.context));
  assert.equal(listener.address._tag, "InetAddressV4");
  const { port } = listener.address;
  let accepted = 0;
  const onAccepted = (message: unknown) => {
    if ((message as { socket: Socket }).socket.localPort === port) accepted += 1;
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => subscribe("net.server.socket", onAccepted)),
    () => Effect.sync(() => unsubscribe("net.server.socket", onAccepted)),
  );
  const sockets = new Set<Socket>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const socket of sockets) socket.destroy();
    }),
  );
  return {
    port,
    /** A stranger's connection. `closed` is how long the listener kept it, in milliseconds. */
    stranger: (text: string) => {
      const opened = Date.now();
      const connected = Promise.withResolvers<void>();
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(text);
        connected.resolve();
      });
      sockets.add(socket);
      // Reset by the limit later on. Before that, it must have reached the listener.
      socket.on("error", connected.reject);
      socket.resume();
      const closed = new Promise<number>((resolve) =>
        socket.once("close", () => {
          sockets.delete(socket);
          // test-time: measurement — Measure the real socket lifetime from its handshake to server disconnect.
          resolve(Date.now() - opened);
        }),
      );
      return { socket, closed, connected: connected.promise };
    },
    open: () => sockets.size,
    connectAll: async <T>(count: number, connectOne: () => Promise<T>) => {
      const connected: T[] = [];
      while (connected.length < count) {
        const size = Math.min(ARRIVING, count - connected.length);
        const expected = accepted + size;
        connected.push(...(await Promise.all(Array.from({ length: size }, connectOne))));
        await expect.poll(() => accepted, { interval: 1 }).toBeGreaterThanOrEqual(expected);
      }
      return connected;
    },
    connect: () =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => resolve(socket));
        sockets.add(socket);
        socket.once("error", reject);
        socket.once("close", () => sockets.delete(socket));
      }),
    get: (path: string, headers: Record<string, string> = {}, socket?: Socket) =>
      new Promise<number>((resolve, reject) => {
        httpRequest(
          {
            hostname: "127.0.0.1",
            port,
            path,
            headers: { Host: host, ...headers },
            // Node ignores createConnection when an agent is set, also with `false`.
            ...(socket ? { createConnection: () => socket } : { agent: false }),
          },
          (response) => {
            response.resume();
            response.once("end", () => resolve(response.statusCode ?? 0));
          },
        )
          .once("error", reject)
          .end();
      }),
    socket: () =>
      rawClient(`ws://127.0.0.1:${port}/rpc`, { headers: { Host: host, Cookie: cookie }, origin }),
  };
});

const callback = `POST /auth/google/callback HTTP/1.1\r\nHost: ${host}\r\nOrigin: null\r\nCookie: __Host-cake-login=`;
const ping = Effect.fn(function* (client: Effect.Success<ReturnType<typeof rawClient>>) {
  client.ws.send(JSON.stringify({ _tag: "Ping" }));
  expect(yield* Queue.take(client.messages)).toEqual({ _tag: "Pong" });
});

it.live("strangers holding connections open can't fill the listener or keep the owner out", () =>
  Effect.gen(function* () {
    const f = yield* setup();
    const signedIn = yield* f.socket();
    yield* Effect.promise(() =>
      f.connectAll(2 * MAX_WAITING, () => f.stranger("GET / HTTP/1.1\r\n").connected),
    );
    yield* Effect.promise(() =>
      expect.poll(() => f.open(), { timeout: 5_000 }).toBeLessThanOrEqual(MAX_WAITING),
    );
    yield* ping(signedIn);
    expect(yield* Effect.promise(() => f.get("/auth/login"))).toBe(200);
    // A page opens many connections at once: HTTP/2 allows a browser 250 requests.
    const page = yield* Effect.promise(() => f.connectAll(250, f.connect));
    const replies = yield* Effect.promise(() =>
      Promise.all(page.map((socket) => f.get("/", { Cookie: cookie }, socket))),
    );
    expect(new Set(replies)).toEqual(new Set([200]));
    yield* ping(yield* f.socket());
    yield* ping(signedIn);
  }).pipe(Effect.scoped),
);

it.live(
  "slow strangers are cut off while a signed-in socket and a slow download carry on",
  () =>
    Effect.gen(function* () {
      const f = yield* setup();
      const signedIn = yield* f.socket();
      const login = yield* Effect.promise(
        () =>
          new Promise<string>((resolve, reject) => {
            httpRequest(
              { hostname: "127.0.0.1", port: f.port, path: "/auth/login", headers: { Host: host } },
              (response) => {
                response.resume();
                resolve(/cake-login=([^;]+)/.exec(String(response.headers["set-cookie"]))![1]!);
              },
            )
              .once("error", reject)
              .end();
          }),
      );
      const strangers = {
        silent: f.stranger(""),
        headers: f.stranger("GET / HTTP/1.1\r\n"),
        // A sign-in that Cake is waiting for, one byte at a time.
        body: f.stranger(
          `${callback}${login}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 9000\r\n\r\n`,
        ),
      };
      // test-time: process — Drip real bytes into a pending TCP connection across its handshake timeout.
      const drip = setInterval(() => {
        strangers.headers.socket.write("A: b\r\n");
        strangers.body.socket.write("a");
      }, 500);
      yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(drip)));

      // A phone that reads a little, then nothing for longer than strangers get.
      const download = Effect.promise(async () => {
        const socket = connect(f.port, "127.0.0.1");
        socket.write(
          `GET /assets/large.png HTTP/1.1\r\nHost: ${host}\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`,
        );
        const ended = new Promise((resolve) => socket.once("close", resolve));
        let received = 0;
        socket.on("data", (data) => {
          if (received === 0) {
            socket.pause();
            // test-time: process — Apply actual backpressure past the server write deadline before draining the socket.
            setTimeout(() => socket.resume(), 33_000);
          }
          received += Buffer.byteLength(data);
        });
        await ended;
        return received;
      });
      const [received, silent, headers, body] = yield* Effect.all(
        [
          download,
          Effect.promise(() => strangers.silent.closed),
          Effect.promise(() => strangers.headers.closed),
          Effect.promise(() => strangers.body.closed),
        ],
        { concurrency: "unbounded" },
      );
      expect(received).toBeGreaterThan(largeAsset.byteLength);
      expect(silent).toBeLessThan(15_000);
      expect(headers).toBeLessThan(15_000);
      expect(body).toBeLessThan(25_000);
      // Idle all this time. An upload travels over the same socket.
      yield* ping(signedIn);
      signedIn.ws.send(" ".repeat(900 * 1024) + JSON.stringify({ _tag: "Ping" }));
      expect(yield* Queue.take(signedIn.messages)).toEqual({ _tag: "Pong" });
    }).pipe(Effect.scoped),
  60_000,
);
