import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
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
import { makeGoogleRemoteAccess } from "../../src/services/remote-access/GoogleRemoteAccess";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { rawClient } from "./fixtures/network-client";
import { forgottenSignIns } from "./fixtures/sign-ins";

const origin = "https://laptop.tailnet.ts.net";
const host = "laptop.tailnet.ts.net";
const session = "signed-in-browser";
const cookie = `__Host-cake-session=${session}`;
/** More than socket buffers hold, so the sender depends on the reader. */
const largeAsset = randomBytes(24 * 1024 * 1024);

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
    makeGoogleRemoteAccess({
      clientId: "test.apps.googleusercontent.com",
      origin,
      allowedEmails: ["owner@gmail.com"],
      bindAccount: async () => {},
      signIns: forgottenSignIns,
      sessions: [
        {
          key: createHash("sha256").update(session).digest("base64url"),
          email: "owner@gmail.com",
          expires: Date.now() + 60 * 60 * 1000,
        },
      ],
    }),
  ).pipe(Effect.provideContext(backend.context));
  assert.equal(listener.address._tag, "InetAddressV4");
  const { port } = listener.address;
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
      const socket = connect(port, "127.0.0.1", () => socket.write(text));
      sockets.add(socket);
      socket.on("error", () => {});
      socket.resume();
      const closed = new Promise<number>((resolve) =>
        socket.once("close", () => {
          sockets.delete(socket);
          resolve(Date.now() - opened);
        }),
      );
      return { socket, closed };
    },
    open: () => sockets.size,
    get: (path: string, headers: Record<string, string> = {}) =>
      new Promise<number>((resolve, reject) => {
        httpRequest(
          { hostname: "127.0.0.1", port, path, agent: false, headers: { Host: host, ...headers } },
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
    for (let index = 0; index < 2 * MAX_WAITING; index++) f.stranger("GET / HTTP/1.1\r\n");
    yield* Effect.promise(() =>
      expect.poll(() => f.open(), { timeout: 5_000 }).toBeLessThanOrEqual(MAX_WAITING),
    );
    yield* ping(signedIn);
    expect(yield* Effect.promise(() => f.get("/auth/login"))).toBe(200);
    // A page opens many connections at once: HTTP/2 allows a browser 250 requests.
    const replies = yield* Effect.promise(() =>
      Promise.all(Array.from({ length: 250 }, () => f.get("/", { Cookie: cookie }))),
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
